-- Clé d'urgence : le délai de 48 heures démarre seulement après l'envoi confirmé
-- d'une alerte e-mail au propriétaire. Sans alerte confirmée, l'accès ne s'ouvre
-- jamais automatiquement ; seule une approbation explicite du propriétaire l'ouvre.
alter table private.liora_emergency_requests
  alter column opens_at drop default,
  alter column opens_at drop not null,
  alter column expires_at drop default,
  alter column expires_at drop not null,
  add column alert_sent_at timestamptz,
  add column alert_failed_at timestamptz,
  add column alert_attempts integer not null default 0 check (alert_attempts between 0 and 1000),
  add column alert_claim uuid,
  add column alert_claim_until timestamptz,
  add constraint liora_emergency_requests_window check ((opens_at is null) = (expires_at is null));

-- Une demande encore en attente n'a jamais été signalée hors de l'application :
-- son délai est suspendu jusqu'à l'envoi confirmé de l'alerte.
update private.liora_emergency_requests
  set opens_at = null, expires_at = null
  where denied_at is null and approved_at is null and opens_at > now();

create or replace function private.liora_emergency_status(p_key private.liora_emergency_keys, p_request private.liora_emergency_requests)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when not private.liora_emergency_key_valid(p_key) then 'revoked'
    when p_request.denied_at is not null then 'denied'
    when p_request.expires_at is not null and now() >= p_request.expires_at then 'expired'
    when p_request.opens_at is not null and now() >= p_request.opens_at then 'active'
    when p_request.opens_at is not null then 'waiting'
    when p_request.alert_failed_at is not null then 'alert_failed'
    else 'notifying'
  end;
$$;

create or replace function private.liora_emergency_request_json(p_key private.liora_emergency_keys, p_request private.liora_emergency_requests)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id',p_request.id,'keyId',p_key.id,
    'ownerName',coalesce((select concat_ws(' ',s.payload->'data'->'profile'->>'firstName',s.payload->'data'->'profile'->>'lastName') from public.liora_snapshots s where s.user_id=p_key.owner_id),''),
    'procheName',p_key.proche_name,'reason',p_request.reason,'requestedAt',p_request.requested_at,
    'opensAt',p_request.opens_at,'expiresAt',p_request.expires_at,'alertSentAt',p_request.alert_sent_at,
    'status',private.liora_emergency_status(p_key,p_request),
    'role',case when auth.uid()=p_key.owner_id then 'owner' else 'recipient' end);
$$;

create or replace function private.liora_emergency_list()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_keys jsonb; v_requests jsonb;
begin
  if not private.liora_user_active() then raise exception using errcode='42501',message='Account session unavailable'; end if;
  select coalesce(jsonb_agg(item),'[]'::jsonb) into v_keys from (
    select private.liora_emergency_key_json(k) item from private.liora_emergency_keys k
    where k.owner_id=auth.uid() order by (k.revoked_at is null) desc,k.created_at desc,k.id limit 100
  ) selected;
  select coalesce(jsonb_agg(item),'[]'::jsonb) into v_requests from (
    select private.liora_emergency_request_json(k,r) item
    from private.liora_emergency_requests r join private.liora_emergency_keys k on k.id=r.key_id
    where k.owner_id=auth.uid() or (r.recipient_id=auth.uid() and exists (
      select 1 from auth.users u where u.id=auth.uid() and u.email_confirmed_at is not null and lower(u.email)=k.recipient_email
    ))
    order by (private.liora_emergency_status(k,r) in ('waiting','notifying','alert_failed')) desc,r.requested_at desc,r.id limit 100
  ) selected;
  return jsonb_build_object('keys',v_keys,'requests',v_requests,'serverNow',now());
end;
$$;

-- Le propriétaire peut toujours refuser, ou autoriser explicitement, avant toute ouverture.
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
    update private.liora_emergency_requests set denied_at=coalesce(denied_at,now()) where id=p_request_id;
  elsif v_status in ('waiting','notifying','alert_failed') then
    update private.liora_emergency_requests set approved_at=now(),opens_at=now(),expires_at=now()+interval '24 hours' where id=p_request_id;
  elsif v_status<>'active' then
    raise exception using errcode='22023',message='Request no longer available';
  end if;
end;
$$;

-- Réservée à l'Edge Function emergency-alert (rôle service_role) : réserve un envoi
-- pour le destinataire authentifié et renvoie l'adresse du propriétaire.
create function private.liora_emergency_alert_claim(p_request_id uuid,p_recipient_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_key private.liora_emergency_keys;
  v_request private.liora_emergency_requests;
  v_owner auth.users;
  v_claim uuid := gen_random_uuid();
  v_status text;
begin
  if p_request_id is null or p_recipient_id is null then return jsonb_build_object('state','unavailable'); end if;
  select * into v_request from private.liora_emergency_requests where id=p_request_id and recipient_id=p_recipient_id for update;
  if not found then return jsonb_build_object('state','unavailable'); end if;
  select * into v_key from private.liora_emergency_keys where id=v_request.key_id;
  if not exists(select 1 from auth.users u where u.id=p_recipient_id and u.email_confirmed_at is not null and lower(u.email)=v_key.recipient_email) then
    return jsonb_build_object('state','unavailable');
  end if;
  if v_request.alert_sent_at is not null then return jsonb_build_object('state','sent'); end if;
  v_status := private.liora_emergency_status(v_key,v_request);
  -- Approuvée, refusée ou révoquée : le propriétaire a déjà agi, aucune alerte à envoyer.
  if v_status not in ('notifying','alert_failed') then return jsonb_build_object('state','not_needed'); end if;
  if v_request.alert_claim_until is not null and v_request.alert_claim_until > now() then return jsonb_build_object('state','busy'); end if;
  if v_request.alert_failed_at is not null and v_request.alert_failed_at > now()-interval '60 seconds' then return jsonb_build_object('state','busy'); end if;
  if v_request.alert_attempts >= 20 then return jsonb_build_object('state','exhausted'); end if;
  select * into v_owner from auth.users where id=v_key.owner_id;
  if not found or v_owner.email is null or v_owner.email_confirmed_at is null then
    update private.liora_emergency_requests set alert_failed_at=now(),alert_attempts=alert_attempts+1 where id=p_request_id;
    return jsonb_build_object('state','no_owner_email');
  end if;
  update private.liora_emergency_requests
    set alert_claim=v_claim,alert_claim_until=now()+interval '2 minutes',alert_attempts=alert_attempts+1
    where id=p_request_id;
  return jsonb_build_object('state','claimed','claim',v_claim,'ownerEmail',v_owner.email,
    'ownerFirstName',coalesce((select s.payload->'data'->'profile'->>'firstName' from public.liora_snapshots s where s.user_id=v_key.owner_id),''),
    'procheName',v_key.proche_name,'requestedAt',v_request.requested_at);
end;
$$;

-- Enregistre le résultat de l'envoi réservé. Le délai de 48 heures démarre à cet instant,
-- uniquement si le serveur SMTP a accepté le message.
create function private.liora_emergency_alert_result(p_request_id uuid,p_claim uuid,p_sent boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_request private.liora_emergency_requests;
begin
  select * into v_request from private.liora_emergency_requests where id=p_request_id for update;
  if not found or p_claim is null or v_request.alert_claim is distinct from p_claim then
    return jsonb_build_object('state','stale');
  end if;
  if p_sent is true then
    update private.liora_emergency_requests set alert_sent_at=now(),alert_failed_at=null,alert_claim=null,alert_claim_until=null,
      opens_at=case when opens_at is null and denied_at is null then now()+interval '48 hours' else opens_at end,
      expires_at=case when opens_at is null and denied_at is null then now()+interval '72 hours' else expires_at end
      where id=p_request_id returning * into v_request;
    return jsonb_build_object('state','sent','opensAt',v_request.opens_at);
  end if;
  update private.liora_emergency_requests set alert_failed_at=now(),alert_claim=null,alert_claim_until=null where id=p_request_id;
  return jsonb_build_object('state','failed');
end;
$$;

create function public.liora_emergency_alert_claim(p_request_id uuid,p_recipient_id uuid)
returns jsonb language sql security invoker set search_path='' as $$ select private.liora_emergency_alert_claim(p_request_id,p_recipient_id); $$;
create function public.liora_emergency_alert_result(p_request_id uuid,p_claim uuid,p_sent boolean)
returns jsonb language sql security invoker set search_path='' as $$ select private.liora_emergency_alert_result(p_request_id,p_claim,p_sent); $$;

grant usage on schema private to service_role;
-- Aucun compte utilisateur ne peut déclarer lui-même qu'une alerte a été envoyée.
revoke all on function private.liora_emergency_alert_claim(uuid,uuid),public.liora_emergency_alert_claim(uuid,uuid),
  private.liora_emergency_alert_result(uuid,uuid,boolean),public.liora_emergency_alert_result(uuid,uuid,boolean)
  from public,anon,authenticated;
grant execute on function private.liora_emergency_alert_claim(uuid,uuid),public.liora_emergency_alert_claim(uuid,uuid),
  private.liora_emergency_alert_result(uuid,uuid,boolean),public.liora_emergency_alert_result(uuid,uuid,boolean)
  to service_role;
