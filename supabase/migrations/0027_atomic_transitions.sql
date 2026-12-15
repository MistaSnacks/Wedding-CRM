-- Test the final roster, after an import, transfer or cascade completes.
-- Lock the parent before the count so two removals cannot each see a survivor.
create function require_household_guest() returns trigger
language plpgsql security definer set search_path = public as $$
declare hid uuid;
begin
  if tg_table_name = 'households' then hid := new.id;
  else hid := old.household_id;
  end if;
  perform 1 from households where id = hid and archived_at is null for update;
  if found and not exists (select 1 from guests where household_id = hid) then
    raise exception 'last_guest';
  end if;
  return null;
end $$;
revoke execute on function require_household_guest() from public, anon, authenticated;

create constraint trigger household_needs_guest after insert or update of archived_at on households
  deferrable initially deferred for each row execute function require_household_guest();
create constraint trigger preserve_guest after delete or update of household_id on guests
  deferrable initially deferred for each row execute function require_household_guest();

-- The schedule and the contract are one write. An exact retry must not
-- overwrite a price that an editor changed after the first successful split.
create function split_budget_line(p_wedding uuid, p_item uuid, p_total bigint, p_deposit bigint,
                                  p_deposit_due date, p_balance_due date, p_actor uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare line budget_items;
begin
  select * into strict line from budget_items where id=p_item and wedding_id=p_wedding for update;
  if split_budget_payment_schedule(p_wedding,p_item,p_total,p_deposit,p_deposit_due,p_balance_due,p_actor) then
    update budget_items set contracted_cents=p_total, contracted_source='manual', updated_at=now()
      where wedding_id=p_wedding and id=p_item;
  elsif line.contracted_cents is distinct from p_total then
    raise exception 'The contract changed after this split. Review the line.';
  end if;
  return line.vendor_id;
end $$;
revoke execute on function split_budget_line(uuid,uuid,bigint,bigint,date,date,uuid) from public,anon,authenticated;
grant execute on function split_budget_line(uuid,uuid,bigint,bigint,date,date,uuid) to service_role;

-- Apply category targets and the ceiling together. Compare the old targets
-- under lock so a stale setup form cannot overwrite a concurrent edit.
create function allocate_budget(p_wedding uuid, p_total bigint, p_previous_total bigint,
                                p_updates jsonb, p_new jsonb, p_actor uuid)
returns void language plpgsql security definer set search_path = public as $$
declare changed int;
begin
  perform 1 from weddings where id=p_wedding and budget_total_cents is not distinct from p_previous_total for update;
  if not found then raise exception 'budget_changed'; end if;
  -- The parent lock also serializes category inserts through their foreign key.
  if (select count(*) from budget_categories where wedding_id=p_wedding) <> jsonb_array_length(p_updates)
    then raise exception 'budget_changed'; end if;
  if p_total < 0 or p_total is distinct from (
    select coalesce(sum((t->>'target_cents')::bigint),0)
    from jsonb_array_elements(p_updates || p_new) t
  ) then raise exception 'Category targets must add up to the budget'; end if;
  update budget_categories c set target_cents=v.target_cents, updated_at=now()
    from jsonb_to_recordset(p_updates) v(id uuid, name text, previous bigint, target_cents bigint, is_contingency boolean)
    where c.wedding_id=p_wedding and c.id=v.id and c.name=v.name and c.is_contingency=v.is_contingency
      and c.target_cents is not distinct from v.previous;
  get diagnostics changed = row_count;
  if changed <> jsonb_array_length(p_updates) then raise exception 'budget_changed'; end if;
  insert into budget_categories(wedding_id,name,slug,sort_order,target_cents,is_contingency)
    select p_wedding,name,slug,sort_order,target_cents,is_contingency
    from jsonb_to_recordset(p_new) v(name text,slug text,sort_order int,target_cents bigint,is_contingency boolean);
  update weddings set budget_total_cents=p_total, updated_at=now() where id=p_wedding;
  insert into activity_log(wedding_id,actor_type,actor_id,action,payload)
    values(p_wedding,'admin',p_actor,'budget.seeded',jsonb_build_object('totalCents',p_total,'created',jsonb_array_length(p_new),'updated',changed));
end $$;
revoke execute on function allocate_budget(uuid,bigint,bigint,jsonb,jsonb,uuid) from public,anon,authenticated;
grant execute on function allocate_budget(uuid,bigint,bigint,jsonb,jsonb,uuid) to service_role;

-- A role edit must not recreate a member whom another owner removed.
create function change_existing_role(p_wedding uuid,p_actor uuid,p_user uuid,p_role text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform 1 from weddings where id=p_wedding for update;
  if not exists(select 1 from wedding_members where wedding_id=p_wedding and user_id=p_user) then
    raise exception 'That person is no longer a member.';
  end if;
  perform manage_wedding_member(p_wedding,p_user,p_role,p_actor,false);
end $$;
revoke execute on function change_existing_role(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function change_existing_role(uuid,uuid,uuid,text) to service_role;

-- Only rows changed by this decision can be undone. The history trigger's
-- snapshot also captures this field when a sheet response changes.
alter table sheet_submissions add column prior_replies jsonb;

-- A stale click must not undo a later match. A unique email can cease
-- to identify the same active household between the scan and this write.
create function decide_sheet_row(p_wedding uuid,p_id uuid,p_version timestamptz,p_household uuid,
                                 p_action text,p_applied jsonb,p_actor uuid,p_new jsonb,p_raw jsonb)
returns boolean language plpgsql security definer set search_path = public as $$
declare s sheet_submissions; target uuid; address text; prior jsonb; restored int;
begin
  select * into s from sheet_submissions where id=p_id and wedding_id=p_wedding for update;
  if not found or s.resolved_at is distinct from p_version or s.raw is distinct from p_raw
    or (p_action='undo' and s.status<>'matched')
    or (p_action<>'undo' and s.status<>'pending')
    or (p_action='auto' and s.resolved_at is not null) then return false; end if;
  if p_action='create' and coalesce(trim(p_new->>'first'),'')='' then return false; end if;
  if p_action in ('auto','match') then
    perform 1 from households where wedding_id=p_wedding and id=p_household and archived_at is null for update;
    if not found then return false; end if;
    if p_action='auto' then
      address := lower(trim(p_raw->>'Email'));
      if coalesce(address,'')='' or not exists (
        select 1 from households where wedding_id=p_wedding and archived_at is null
          and lower(trim(email))=address having count(*)=1 and bool_and(id=p_household)
      ) then return false; end if;
    end if;
  end if;
  target := resolve_sheet_submission(p_wedding,p_id,p_household,p_action,p_applied,p_actor,p_new,p_raw);
  if p_action='undo' and s.prior_replies is not null then
    update guest_event_responses r set attending='pending', meal_option_id=v.meal_option_id,
      responded_at=v.responded_at, responded_via=v.responded_via
    from jsonb_to_recordset(s.prior_replies) v(guest_id uuid,event_id uuid,meal_option_id uuid,
      responded_at timestamptz,responded_via text)
    where r.guest_id=v.guest_id and r.event_id=v.event_id and r.wedding_id=p_wedding
      and r.attending='no' and r.responded_at=s.resolved_at and r.responded_via='admin'
      and r.guest_id in (select id from guests where household_id=target);
    get diagnostics restored = row_count;
    if restored <> jsonb_array_length(s.prior_replies) then
      raise exception 'A guest reply changed. Review the household before undo.';
    end if;
  elsif (p_action='create' and p_new->>'status'='declined')
    or (p_action in ('match','auto') and p_applied->'rsvp_status'->>'to'='declined') then
    -- Update only pending, invited replies. Never overwrite a guest's answer.
    with pending as materialized (
      select r.* from guest_event_responses r join guests g on g.id=r.guest_id
      join household_event_invites i on i.household_id=g.household_id and i.event_id=r.event_id
      join events e on e.id=i.event_id and e.rsvp_enabled
      where g.household_id=target and r.wedding_id=p_wedding and r.attending='pending' for update of r
    ), changed as (
      update guest_event_responses r set attending='no',meal_option_id=null,responded_at=now(),responded_via='admin'
      from pending v where r.guest_id=v.guest_id and r.event_id=v.event_id returning v.*
    ) select jsonb_agg(to_jsonb(changed)) into prior from changed;
    if prior is null then raise exception 'No pending invitations. Review this household.'; end if;
  end if;
  if s.prior_replies is not null or prior is not null then
    update sheet_submissions set prior_replies=prior where id=p_id;
  end if;
  return true;
end $$;
revoke execute on function decide_sheet_row(uuid,uuid,timestamptz,uuid,text,jsonb,uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function decide_sheet_row(uuid,uuid,timestamptz,uuid,text,jsonb,uuid,jsonb,jsonb) to service_role;
