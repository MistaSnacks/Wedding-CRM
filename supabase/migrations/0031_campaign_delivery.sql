-- All current email templates include a link to the RSVP form.
create function campaign_eligible(p_wedding uuid) returns setof households
language sql stable security definer set search_path=public as $$
  select h.* from households h
  where h.wedding_id=p_wedding and h.archived_at is null and nullif(trim(h.email),'') is not null
    and exists(select 1 from guests g where g.wedding_id=h.wedding_id and g.household_id=h.id)
    and exists(select 1 from household_event_invites i join events e on e.id=i.event_id and e.wedding_id=i.wedding_id
      where i.wedding_id=h.wedding_id and i.household_id=h.id and e.rsvp_enabled)
    and not exists(select 1 from email_suppressions s where s.wedding_id=h.wedding_id and s.email=lower(trim(h.email)))
$$;

-- Keep the review, the overview count and the send-time check on one rule.
create function reminder_candidates(p_wedding uuid) returns setof households
language sql stable security definer set search_path=public as $$
  select h.* from households h
  where h.wedding_id=p_wedding and h.archived_at is null and h.rsvp_status in ('pending','started')
    and not exists (
      select 1 from communication_recipients r join communications c on c.id=r.communication_id
      where r.household_id=h.id and r.wedding_id=p_wedding and c.wedding_id=p_wedding
        and c.type='reminder' and c.sent_at>=now()-interval '7 days'
        and r.status in ('queued','sent','delivered','opened')
    )
$$;

create function reminder_count(p_wedding uuid) returns integer
language sql stable security definer set search_path=public as $$
  select count(*)::integer from reminder_candidates(p_wedding) c join campaign_eligible(p_wedding) e using(id)
$$;

-- The signed review ID is the primary key. A second submit cannot dispatch.
create function record_campaign(p_wedding uuid,p_id uuid,p_type text,p_channel text,p_subject text,
  p_filter jsonb,p_actor uuid,p_recipients jsonb) returns uuid
language plpgsql security definer set search_path=public as $$
declare cid uuid := coalesce(p_id,gen_random_uuid()); n int;
begin
  if p_channel='email' and (p_id is null or jsonb_array_length(p_recipients)=0) then
    raise exception 'Review the recipients before sending';
  end if;
  -- Separate reviews can overlap. Recheck the cooldown after the first commit.
  if p_type='reminder' then perform pg_advisory_xact_lock(hashtextextended(p_wedding::text||':reminders',0)); end if;
  insert into communications(id,wedding_id,type,channel,subject,audience_filter,sent_by,sent_at)
    values(cid,p_wedding,p_type,p_channel,p_subject,p_filter,p_actor,now());
  insert into communication_recipients(wedding_id,communication_id,household_id,email,status)
  select p_wedding,cid,h.id,h.email,case when p_channel='manual' then 'sent' else 'queued' end
  from jsonb_to_recordset(p_recipients) r(id uuid,email text,access_token text,invite_code text,preferred_locale text)
  join households h on h.id=r.id and h.wedding_id=p_wedding and h.archived_at is null
  where (p_filter->>'audience' is distinct from 'not_responded' or h.id in (select id from reminder_candidates(p_wedding)))
    and (p_channel='manual' or (
    h.id in (select id from campaign_eligible(p_wedding)) and h.email=r.email
    and h.access_token=r.access_token and h.invite_code=r.invite_code
    and h.preferred_locale is not distinct from r.preferred_locale
  )) for share of h;
  get diagnostics n = row_count;
  if n is distinct from jsonb_array_length(p_recipients)
     or n<>(select count(distinct household_id) from communication_recipients where communication_id=cid) then
    raise exception 'Recipients changed. Review the campaign again.';
  end if;
  insert into activity_log(wedding_id,actor_type,actor_id,action,payload)
    values(p_wedding,'admin',p_actor,'communication.'||p_type||case when p_channel='email' then '.queued' else '.sent' end,
      jsonb_build_object('commId',cid,'channel',p_channel,'recipients',n));
  return cid;
end $$;

-- Serialize both arrival orders on the globally unique provider message ID.
-- A callback can arrive before the provider returns to the send action.
create index email_callbacks_unmatched on email_webhook_events(message_id) where processed_at is null;
create function record_email_callback(p_id text,p_message text,p_type text)
returns void language plpgsql security definer set search_path=public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_message,0));
  perform apply_email_event(p_id,p_message,p_type);
end $$;

create function finish_recipient(p_wedding uuid,p_campaign uuid,p_household uuid,p_message text)
returns void language plpgsql security definer set search_path=public as $$
declare e email_webhook_events;
begin
  if p_message is not null then perform pg_advisory_xact_lock(hashtextextended(p_message,0)); end if;
  update communication_recipients set resend_message_id=p_message,updated_at=now(),
    status=case when p_message is null then 'failed' else 'sent' end
  where wedding_id=p_wedding and communication_id=p_campaign and household_id=p_household and status='queued';
  if not found then raise exception 'No queued recipient in this campaign'; end if;
  for e in select * from email_webhook_events where message_id=p_message and processed_at is null order by received_at loop
    perform apply_email_event(e.id,e.message_id,e.event_type);
  end loop;
end $$;
revoke execute on function reminder_candidates(uuid),reminder_count(uuid),campaign_eligible(uuid),record_campaign(uuid,uuid,text,text,text,jsonb,uuid,jsonb),
  record_email_callback(text,text,text),finish_recipient(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function reminder_candidates(uuid),reminder_count(uuid),campaign_eligible(uuid),record_campaign(uuid,uuid,text,text,text,jsonb,uuid,jsonb),
  record_email_callback(text,text,text),finish_recipient(uuid,uuid,uuid,text) to service_role;
