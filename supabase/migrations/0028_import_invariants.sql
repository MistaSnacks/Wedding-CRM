-- The guest trigger in 0015 creates pending rows. Update those rows in one
-- statement per guest. Let the same trigger derive the status for CSV and
-- guest edits. The earlier importer overwrote that result even for a missing meal.
create or replace function import_households(p_wedding_id uuid,p_run_id uuid,p_households jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  hh jsonb; guest jsonb; hid uuid; gid uuid;
  n_households integer := 0; n_guests integer := 0; stats_out jsonb;
begin
  update imports set status='committed'
    where wedding_id=p_wedding_id and id=p_run_id and status='validated';
  if not found then raise exception 'import run % is not in a committable state', p_run_id; end if;

  for hh in select value from jsonb_array_elements(p_households) loop
    n_households := n_households+1;
    begin
      if coalesce(jsonb_array_length(hh->'guests'),0)=0 then raise exception 'last_guest'; end if;
      if jsonb_array_length(hh->'guests') > (hh->>'maxPartySize')::int then raise exception 'over_party_size'; end if;
      if (select count(*) from jsonb_array_elements(hh->'guests') g where g->>'origin'='plus_one')
           > (hh->>'plusOneSlots')::int then raise exception 'no_plus_one_slot'; end if;
      insert into households(wedding_id,display_name,primary_contact_name,email,phone,mailing_address,
        max_party_size,plus_one_slots,preferred_locale,tags,internal_notes,invite_code,access_token)
      values(p_wedding_id,hh->>'displayName',hh->>'primaryContactName',hh->>'email',hh->>'phone',
        nullif(hh->'mailingAddress','null'::jsonb),(hh->>'maxPartySize')::int,(hh->>'plusOneSlots')::int,
        coalesce(hh->>'preferredLocale','en'),array(select jsonb_array_elements_text(hh->'tags')),
        hh->>'internalNotes',hh->>'inviteCode',hh->>'accessToken') returning id into hid;

      insert into household_event_invites(wedding_id,household_id,event_id)
        select p_wedding_id,hid,e.id from events e
        where e.wedding_id=p_wedding_id and not (coalesce(hh->'notInvitedEventIds','[]') ? e.id::text)
          and (e.visibility='all' or exists (
            select 1 from jsonb_array_elements(hh->'guests') g
            where g->'attendingByEventId'->>e.id::text in ('yes','no')
          ));

      for guest in select value from jsonb_array_elements(hh->'guests') loop
        insert into guests(wedding_id,household_id,first_name,last_name,age_type,relationship,origin,dietary_restrictions)
        values(p_wedding_id,hid,guest->>'firstName',guest->>'lastName',coalesce(guest->>'ageType','adult'),
          guest->>'relationship',coalesce(guest->>'origin','named'),guest->>'dietaryRestrictions') returning id into gid;
        n_guests := n_guests+1;

        update guest_event_responses r set
          attending=coalesce(guest->'attendingByEventId'->>r.event_id::text,'pending'),
          meal_option_id=case when guest->'attendingByEventId'->>r.event_id::text='no' then null
            else (select m.id from meal_options m where m.wedding_id=p_wedding_id
              and m.id=nullif(guest->>'mealOptionId','')::uuid and m.is_active
              and (m.event_id is null or m.event_id=r.event_id)
              and (not m.is_kids_meal or coalesce(guest->>'ageType','adult')<>'adult')) end
        where r.wedding_id=p_wedding_id and r.guest_id=gid
          and (guest ? 'mealOptionId' or coalesce(guest->'attendingByEventId'->>r.event_id::text,'pending')<>'pending');
      end loop;
    exception when others then
      raise exception 'household "%" (row %): %',hh->>'displayName',n_households,sqlerrm;
    end;
  end loop;
  stats_out := jsonb_build_object('households',n_households,'guests',n_guests);
  update imports set stats=stats_out where id=p_run_id and wedding_id=p_wedding_id;
  return stats_out;
end $$;
revoke execute on function import_households(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function import_households(uuid,uuid,jsonb) to service_role;
