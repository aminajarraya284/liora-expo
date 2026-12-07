-- Clé d'urgence : le délai de 48 heures commence seulement après l'envoi confirmé
-- d'une alerte e-mail au propriétaire. Sans alerte confirmée, l'accès ne s'ouvre jamais seul.
alter table private.liora_emergency_requests
  alter column opens_at drop default,
  alter column opens_at drop not null,
  alter column expires_at drop default,
  alter column expires_at drop not null,
  add column alert_sent_at timestamptz,
  add column alert_attempts integer not null default 0,
  add column alert_claimed_until timestamptz,
  add column alert_failed_at timestamptz,
  add constraint liora_emergency_requests_window check ((opens_at is null) = (expires_at is null)),
  add constraint liora_emergency_requests_alert_attempts check (alert_attempts between 0 and 1000);

-- Les demandes encore en attente avant cette migration n'ont jamais été signalées hors de
-- l'application : leur délai est suspendu jusqu'à une alerte confirmée.
update private.liora_emergency_requests
  set opens_at = null, expires_at = null
  where denied_at is null and approved_at is null and alert_sent_at is null and opens_at > now();

create or replace function private.liora_emergency_status(p_key private.liora_emergency_keys, p_request private.liora_emergency_requests)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when not private.liora_emergency_key_valid(p_key) then 'revoked'
    when p_request.denied_at is not null then 'denied'
    when p_request.opens_at is null then
      case when p_request.alert_claimed_until > now() then 'alerting' else 'alert_failed' end
    when now() >= p_request.expires_at then 'expired'
    when now() >= p_request.opens_at then 'active'
    else 'waiting'
  end;
$$;

create or replace function private.liora_emergency_request_json(p_key private.liora_emergency_keys, p_request private.liora_emergency_requests)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id',p_request.id,'keyId',p_key.id,
    'ownerName',coalesce((select concat_ws(' ',s.payload->'data'->'profile'->>'firstName',s.payload->'data'->'profile'->>'lastName') from public.liora_snapshots s where s.user_id=p_key.owner_id),''),
    'procheName',p_key.proche_name,'reason',p_request.reason,'requestedAt',p_request.requested_at,
    'alertSentAt',p_request.alert_sent_at,
    'opensAt',p_request.opens_at,'expiresAt',p_request.expires_at,
    'status',private.liora_emergency_status(p_key,p_request),
    'role',case when auth.uid()=p_key.owner_id then 'owner' else 'recipient' end);
$$;

-- Une approbation explicite reste possible même si l'alerte n'a pas pu être envoyée.
create or replace function private.liora_emergency_decide(p_request_id uuid,p_decision text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_key private.liora_emergency_keys; v_request private.liora_emergency_requests; v_status text;
begin
  if not private.liora_user_active() then raise exception using errcode='42501',message='Account session unavailable'; end if;
  if p_decision is null or p_decision not in ('approve','deny') then raise exception using errcode='22023',message='Invalid decision'; end if;
  select k.* into v_key from private.liora_emergency_keys k join private.liora_emergency_requests r on r.key_id=k.id
    where r.id=p_request_id and k.owner_id=auth.uid() for update of k;
  if not found then raise exception using errcode='42501',message='Request unavailable'; end if;
  select * into v_request from private.liora_emergency_requests where id=p_request_id for update;
  v_status := private.liora_emergency_status(v_key,v_request);
  if p_decision='deny' then
    update private.liora_emergency_requests set denied_at=coalesce(denied_at,now()),alert_claimed_until=null where id=p_request_id;
  elsif v_status in ('waiting','alerting','alert_failed') then
    update private.liora_emergency_requests set approved_at=now(),opens_at=now(),expires_at=now()+interval '24 hours' where id=p_request_id;
  elsif v_status<>'active' then
    raise exception using errcode='22023',message='Request no longer available';
  end if;
end;
$$;

-- Réservé à l'Edge Function emergency-alert (rôle service_role) : réserve l'envoi pour
-- deux minutes et renvoie l'adresse du propriétaire, jamais exposée au destinataire.
create function private.liora_emergency_alert_claim(p_request_id uuid,p_recipient_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_key private.liora_emergency_keys;
  v_request private.liora_emergency_requests;
  v_status text;
  v_owner_email text;
  v_owner_name text;
begin
  if p_request_id is null or p_recipient_id is null then return jsonb_build_object('state','unavailable'); end if;
  select k.* into v_key from private.liora_emergency_keys k join private.liora_emergency_requests r on r.key_id=k.id
    where r.id=p_request_id for update of k;
  if not found then return jsonb_build_object('state','unavailable'); end if;
  select * into v_request from private.liora_emergency_requests where id=p_request_id for update;
  if v_request.recipient_id<>p_recipient_id
    or not exists(select 1 from auth.users u where u.id=p_recipient_id and u.email_confirmed_at is not null and lower(u.email)=v_key.recipient_email)
  then return jsonb_build_object('state','unavailable'); end if;
  v_status := private.liora_emergency_status(v_key,v_request);
  if v_status='alerting' then return jsonb_build_object('state','busy'); end if;
  if v_status<>'alert_failed' then return jsonb_build_object('state','done','status',v_status); end if;
  if v_request.alert_attempts>=5 then return jsonb_build_object('state','exhausted'); end if;
  select u.email into v_owner_email from auth.users u where u.id=v_key.owner_id and u.email_confirmed_at is not null;
  update private.liora_emergency_requests set alert_attempts=alert_attempts+1,
    alert_claimed_until=case when v_owner_email is null then null else now()+interval '2 minutes' end,
    alert_failed_at=case when v_owner_email is null then now() else alert_failed_at end
    where id=p_request_id;
  if v_owner_email is null then return jsonb_build_object('state','no_owner_email'); end if;
  select nullif(btrim(s.payload->'data'->'profile'->>'firstName'),'') into v_owner_name
    from public.liora_snapshots s where s.user_id=v_key.owner_id;
  return jsonb_build_object('state','send','ownerEmail',v_owner_email,'ownerFirstName',coalesce(v_owner_name,''),
    'procheName',v_key.proche_name,'requestedAt',v_request.requested_at);
end;
$$;

-- Le délai de 48 heures part de l'heure de confirmation de l'envoi par le serveur SMTP.
create function private.liora_emergency_alert_result(p_request_id uuid,p_sent boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_key private.liora_emergency_keys; v_request private.liora_emergency_requests;
begin
  if p_request_id is null or p_sent is null then raise exception using errcode='22023',message='Invalid alert result'; end if;
  select k.* into v_key from private.liora_emergency_keys k join private.liora_emergency_requests r on r.key_id=k.id
    where r.id=p_request_id for update of k;
  if not found then raise exception using errcode='22023',message='Request unavailable'; end if;
  if p_sent then
    update private.liora_emergency_requests set alert_sent_at=coalesce(alert_sent_at,now()),alert_claimed_until=null,alert_failed_at=null,
      opens_at=case when opens_at is null and denied_at is null then now()+interval '48 hours' else opens_at end,
      expires_at=case when opens_at is null and denied_at is null then now()+interval '72 hours' else expires_at end
      where id=p_request_id returning * into v_request;
  else
    update private.liora_emergency_requests set alert_claimed_until=null,alert_failed_at=now()
      where id=p_request_id and alert_sent_at is null returning * into v_request;
    if not found then select * into v_request from private.liora_emergency_requests where id=p_request_id; end if;
  end if;
  return jsonb_build_object('status',private.liora_emergency_status(v_key,v_request),'opensAt',v_request.opens_at,'alertSentAt',v_request.alert_sent_at);
end;
$$;

create function public.liora_emergency_alert_claim(p_request_id uuid,p_recipient_id uuid)
returns jsonb language sql security invoker set search_path='' as $$ select private.liora_emergency_alert_claim(p_request_id,p_recipient_id); $$;
create function public.liora_emergency_alert_result(p_request_id uuid,p_sent boolean)
returns jsonb language sql security invoker set search_path='' as $$ select private.liora_emergency_alert_result(p_request_id,p_sent); $$;

revoke all on function private.liora_emergency_status(private.liora_emergency_keys,private.liora_emergency_requests),
  private.liora_emergency_request_json(private.liora_emergency_keys,private.liora_emergency_requests)
  from public,anon,authenticated;
revoke all on function private.liora_emergency_alert_claim(uuid,uuid),public.liora_emergency_alert_claim(uuid,uuid),
  private.liora_emergency_alert_result(uuid,boolean),public.liora_emergency_alert_result(uuid,boolean)
  from public,anon,authenticated;
grant usage on schema private to service_role;
grant execute on function private.liora_emergency_alert_claim(uuid,uuid),public.liora_emergency_alert_claim(uuid,uuid),
  private.liora_emergency_alert_result(uuid,boolean),public.liora_emergency_alert_result(uuid,boolean)
  to service_role;
