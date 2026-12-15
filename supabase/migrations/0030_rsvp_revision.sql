-- Return the revision with the same snapshot that populates the form. A change
-- to a reply or dietary note must be detectable even if the status stays put.
alter table households
  add column rsvp_revision text not null default '0',
  add column rsvp_last_request text;

-- One revision per transaction, even when a family changes dozens of replies.
-- The transaction id is an opaque equality token, never an ordering guarantee.
create function touch_rsvp_revision() returns trigger
language plpgsql security definer set search_path=public as $$
declare ids uuid[]; revision text := pg_current_xact_id()::text;
begin
  if tg_table_name = 'guest_event_responses' then
    select array_agg(distinct household_id) into ids from guests
      where id in (old.guest_id, new.guest_id);
  elsif tg_table_name = 'events' then
    select array_agg(household_id) into ids from household_event_invites where event_id = new.id;
  elsif tg_table_name = 'meal_options' then
    select array_agg(household_id) into ids from household_event_invites
      where wedding_id=coalesce(new.wedding_id,old.wedding_id)
        and (event_id=any(array[old.event_id,new.event_id])
          or (tg_op<>'DELETE' and new.event_id is null) or (tg_op<>'INSERT' and old.event_id is null));
  else
    ids := array[old.household_id, new.household_id];
  end if;
  update households set rsvp_revision=revision, rsvp_last_request=null
    where id = any(ids) and rsvp_revision <> revision;
  return null;
end $$;
revoke execute on function touch_rsvp_revision() from public, anon, authenticated;
create trigger guest_revision after insert or update or delete on guests
  for each row execute function touch_rsvp_revision();
create trigger reply_revision after insert or update or delete on guest_event_responses
  for each row execute function touch_rsvp_revision();
create trigger answer_revision after insert or update or delete on rsvp_answers
  for each row execute function touch_rsvp_revision();
create trigger invitation_revision after insert or update or delete on household_event_invites
  for each row execute function touch_rsvp_revision();
create trigger menu_revision after insert or update or delete on meal_options
  for each row execute function touch_rsvp_revision();
create trigger enabled_event_revision after update of rsvp_enabled on events
  for each row when (old.rsvp_enabled is distinct from new.rsvp_enabled)
  execute function touch_rsvp_revision();

-- A lost HTTP response may cause a retry. Only the identical payload from the
-- same base revision can replay, and only until the next edit to this RSVP.
create function submit_guest_rsvp(p_wedding_id uuid, p_household_id uuid, p_expected_revision text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare h households%rowtype; request_hash text; result jsonb;
begin
  select * into h from households
    where id=p_household_id and wedding_id=p_wedding_id and archived_at is null for update;
  if not found then raise exception 'not_found'; end if;
  request_hash := md5(jsonb_build_array(p_expected_revision, p_payload)::text);
  if h.rsvp_last_request = request_hash then
    return jsonb_build_object('status',h.rsvp_status,'revision',h.rsvp_revision,'replayed',true);
  end if;
  if exists(select 1 from weddings where id=p_wedding_id and rsvp_deadline <= now()) then
    raise exception 'deadline_passed';
  end if;
  if h.rsvp_revision is distinct from p_expected_revision then raise exception 'rsvp_changed'; end if;
  if p_payload->'complete' is distinct from 'true'::jsonb
     or coalesce(jsonb_array_length(p_payload->'responses'),0) = 0 then
    raise exception 'incomplete_rsvp';
  end if;
  result := submit_rsvp(h.id,
    (p_payload - 'confirmation' - 'actor_id' - 'remove_plus_one_ids') || '{"via":"guest"}'::jsonb);
  update households set rsvp_last_request=request_hash where id=h.id returning * into h;
  return jsonb_build_object('status',result->>'status','revision',h.rsvp_revision,'replayed',false);
end $$;
revoke execute on function submit_guest_rsvp(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function submit_guest_rsvp(uuid,uuid,text,jsonb) to service_role;

-- Only currently offered options create a requirement. A saved dish still
-- counts if it was later retired, as long as the guest and event remain eligible.
create or replace function recompute_rsvp_status(p_wedding_id uuid, p_household_ids uuid[])
returns void language sql security definer set search_path=public as $$
  with facts as (
    select h.id, count(e.id) total,
      count(e.id) filter(where r.attending='no') declined,
      count(e.id) filter(where r.attending in ('yes','no')) answered,
      count(e.id) filter(where r.attending='yes' and exists (
        select 1 from meal_options m where m.wedding_id=h.wedding_id and m.is_active
          and (m.event_id is null or m.event_id=e.id) and (g.age_type<>'adult' or not m.is_kids_meal)
      ) and not exists (
        select 1 from meal_options m where m.id=r.meal_option_id and m.wedding_id=h.wedding_id
          and (m.event_id is null or m.event_id=e.id) and (g.age_type<>'adult' or not m.is_kids_meal)
      )) missing_meal
    from households h
    left join guests g on g.household_id=h.id and g.wedding_id=h.wedding_id
    left join household_event_invites i on i.household_id=h.id and i.wedding_id=h.wedding_id
    left join events e on e.id=i.event_id and e.wedding_id=h.wedding_id and e.rsvp_enabled and g.id is not null
    left join guest_event_responses r on r.guest_id=g.id and r.event_id=e.id and r.wedding_id=h.wedding_id
    where h.wedding_id=p_wedding_id and h.id=any(p_household_ids) group by h.id
  ), derived as (
    select id, case when total=0 then 'pending' when declined=total then 'declined'
      when answered=total and missing_meal=0 then 'completed'
      when answered>0 then 'started' else 'pending' end status from facts
  )
  update households h set rsvp_status=d.status,updated_at=now()
    from derived d where h.id=d.id and h.rsvp_status<>d.status;
$$;

-- Keep a separate contact version. A reply must not reset an open notes form.
alter table households add column contact_revision text not null default '0';
create function guard_household_edit() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  new.contact_revision := pg_current_xact_id()::text;
  if (old.max_party_size,old.plus_one_slots) is distinct from (new.max_party_size,new.plus_one_slots) then
    if (select count(*) from guests where household_id=old.id) > new.max_party_size or
       (select count(*) from guests where household_id=old.id and origin='plus_one') > new.plus_one_slots then
      raise exception 'occupied_slots';
    end if;
    new.rsvp_revision := new.contact_revision;
    new.rsvp_last_request := null;
  end if;
  return new;
end $$;
revoke execute on function guard_household_edit() from public,anon,authenticated;
create trigger household_editor_version before update of display_name,email,phone,mailing_address,
  max_party_size,plus_one_slots,internal_notes on households for each row execute function guard_household_edit();

-- The admin can change one answer. Compare the rendered version under the
-- same lock as the public submission, even if the aggregate status is unchanged.
create function submit_admin_reply(p_wedding uuid,p_household uuid,p_revision text,p_response jsonb,p_actor uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare h households;
begin
  select * into h from households where wedding_id=p_wedding and id=p_household and archived_at is null for update;
  if not found then raise exception 'not_found'; end if;
  if h.rsvp_revision is distinct from p_revision or not exists (
    select 1 from household_event_invites where wedding_id=p_wedding and household_id=h.id
      and event_id=(p_response->>'event_id')::uuid
  ) then raise exception 'rsvp_changed'; end if;
  if p_response->>'meal_option_id' is not null and not exists (
    select 1 from meal_options m where m.id=(p_response->>'meal_option_id')::uuid and m.wedding_id=p_wedding
      and (m.is_active or exists (select 1 from guest_event_responses r where r.wedding_id=p_wedding
        and r.guest_id=(p_response->>'guest_id')::uuid and r.event_id=(p_response->>'event_id')::uuid and r.meal_option_id=m.id))
  ) then raise exception 'invalid_meal'; end if;
  return submit_rsvp(h.id,jsonb_build_object('via','admin','actor_id',p_actor,'complete',false,'responses',jsonb_build_array(p_response)));
end $$;
revoke execute on function submit_admin_reply(uuid,uuid,text,jsonb,uuid) from public,anon,authenticated;
grant execute on function submit_admin_reply(uuid,uuid,text,jsonb,uuid) to service_role;
