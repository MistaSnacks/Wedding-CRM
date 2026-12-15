-- The import and manual creation paths read events after they insert a
-- household. A scope change must either see that household or finish first.
-- Shared locks let unrelated household inserts proceed together.
create function lock_new_household_scope() returns trigger
language plpgsql set search_path=public as $$
begin
  perform pg_advisory_xact_lock_shared(hashtextextended(new.wedding_id::text || ':event-scope', 0));
  return new;
end $$;
revoke execute on function lock_new_household_scope() from public, anon, authenticated;
create trigger lock_new_household_scope before insert on households
  for each row execute function lock_new_household_scope();

-- Reordering and seating publication do not touch any form field.
alter table events add column edit_revision integer not null default 0;

create function save_event(p_wedding_id uuid, p_event_id uuid, p_visibility text,
                           p_fields jsonb, p_revision integer, p_actor_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  previous events;
  draft events;
  saved events;
  added integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_wedding_id::text || ':event-scope', 0));
  if p_event_id is not null then
    select * into previous from events
      where id=p_event_id and wedding_id=p_wedding_id for no key update;
    if not found then raise exception 'Event not found in this wedding.'; end if;
    if p_fields is not null and previous.edit_revision is distinct from p_revision then
      raise exception 'Someone changed this event. Reopen the form before you save.';
    end if;
  end if;

  if p_fields is null then
    if p_event_id is null then raise exception 'Choose an event.'; end if;
    if previous.visibility = p_visibility then
      return jsonb_build_object('id', p_event_id, 'openInvites', false);
    end if;
    update events set visibility=p_visibility, edit_revision=edit_revision+1
      where id=p_event_id and wedding_id=p_wedding_id returning * into saved;
  else
    draft := jsonb_populate_record(null::events, p_fields);
    if p_event_id is null then
      insert into events(wedding_id, name, starts_at, ends_at, venue_name, venue_address,
                         dress_code, visibility, rsvp_enabled, sort_order)
      values(p_wedding_id, draft.name, draft.starts_at, draft.ends_at, draft.venue_name,
             draft.venue_address, draft.dress_code, p_visibility, draft.rsvp_enabled,
             (select coalesce(max(sort_order),-1)+1 from events where wedding_id=p_wedding_id))
      returning * into saved;
    else
      update events set name=draft.name, starts_at=draft.starts_at, ends_at=draft.ends_at,
        venue_name=draft.venue_name, venue_address=draft.venue_address, dress_code=draft.dress_code,
        visibility=p_visibility, rsvp_enabled=draft.rsvp_enabled, edit_revision=edit_revision+1
        where id=p_event_id and wedding_id=p_wedding_id returning * into saved;
    end if;
  end if;

  -- Only switching to Everyone grants invitations. Re-saving it preserves
  -- every exception. Narrowing the rule preserves existing invitations.
  if p_visibility='all' and previous.visibility is distinct from 'all' then
    insert into household_event_invites(wedding_id, household_id, event_id)
      select p_wedding_id, h.id, saved.id from households h
      where h.wedding_id=p_wedding_id and h.archived_at is null
      order by h.id on conflict do nothing;
    get diagnostics added = row_count;
  end if;
  insert into activity_log(wedding_id,actor_type,actor_id,action,payload)
    values(p_wedding_id,'admin',p_actor_id,case when p_event_id is null then 'event.created' else 'event.updated' end,
      jsonb_build_object('eventId',saved.id,'name',saved.name,'visibility',saved.visibility,'added',added));
  return jsonb_build_object('id',saved.id,
    'openInvites',p_visibility='invited_only' and previous.visibility is distinct from 'invited_only');
end $$;
revoke execute on function save_event(uuid,uuid,text,jsonb,integer,uuid) from public, anon, authenticated;
grant execute on function save_event(uuid,uuid,text,jsonb,integer,uuid) to service_role;

-- Use one snapshot and one definition for both the preview and the guard.
create function event_deletion_impact(p_wedding_id uuid, p_event_id uuid)
returns jsonb language sql stable security definer set search_path=public as $$
  with impact as (
    select jsonb_build_object(
      'households',(select count(*) from household_event_invites where event_id=p_event_id and wedding_id=p_wedding_id),
      'replied',count(distinct g.household_id) filter(where r.attending<>'pending'),
      'mealsChosen',count(r.meal_option_id),'responseRows',count(*),
      'dishes',(select count(*) from meal_options where event_id=p_event_id and wedding_id=p_wedding_id),
      'tables',(select count(*) from seating_tables where event_id=p_event_id and wedding_id=p_wedding_id),
      'seats',(select count(*) from seat_assignments where event_id=p_event_id and wedding_id=p_wedding_id),
      'questions',(select count(*) from rsvp_questions where event_id=p_event_id and wedding_id=p_wedding_id),
      'answers',(select count(*) from rsvp_answers a join rsvp_questions q on q.id=a.question_id
        where q.event_id=p_event_id and q.wedding_id=p_wedding_id),
      'budgetLinks',(select count(*) from budget_headcount_links where event_id=p_event_id and wedding_id=p_wedding_id)
    ) as counts
    from guest_event_responses r join guests g on g.id=r.guest_id
    where r.event_id=p_event_id and r.wedding_id=p_wedding_id
  )
  select counts || jsonb_build_object('requiresConfirmation',exists(
    select 1 from jsonb_each_text(counts) where key not in ('households','responseRows') and value::bigint>0
  )) from impact where exists(select 1 from events where id=p_event_id and wedding_id=p_wedding_id);
$$;
revoke execute on function event_deletion_impact(uuid,uuid) from public, anon, authenticated;
grant execute on function event_deletion_impact(uuid,uuid) to service_role;

-- Event and question locks stop new references. Lock current replies too,
-- since changing a meal or a yes/no answer need not change a foreign key.
create function delete_event(p_wedding_id uuid, p_event_id uuid, p_name text, p_actor_id uuid, p_review jsonb)
returns void language plpgsql security definer set search_path=public as $$
declare title text; impact jsonb;
begin
  select name into title from events where id=p_event_id and wedding_id=p_wedding_id for update;
  if not found then raise exception 'Event not found in this wedding.'; end if;
  perform 1 from rsvp_questions where event_id=p_event_id and wedding_id=p_wedding_id order by id for update;
  perform 1 from guest_event_responses where event_id=p_event_id and wedding_id=p_wedding_id
    order by guest_id for update;
  impact := event_deletion_impact(p_wedding_id,p_event_id);
  if impact is distinct from p_review then
    raise exception 'The event changed. Review what will be deleted and try again.';
  end if;
  if (impact->>'requiresConfirmation')::boolean
     and (coalesce(trim(p_name),'')='' or trim(p_name)<>trim(title)) then
    raise exception 'Confirm the current event name before deleting its data.';
  end if;
  delete from events where id=p_event_id and wedding_id=p_wedding_id;
  insert into activity_log(wedding_id,actor_type,actor_id,action,payload)
    values(p_wedding_id,'admin',p_actor_id,'event.removed',
      jsonb_build_object('eventId',p_event_id,'name',title,'destroyed',impact));
end $$;
revoke execute on function delete_event(uuid,uuid,text,uuid,jsonb) from public, anon, authenticated;
grant execute on function delete_event(uuid,uuid,text,uuid,jsonb) to service_role;
