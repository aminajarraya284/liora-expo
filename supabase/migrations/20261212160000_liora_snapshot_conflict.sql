-- PostgREST traduit normalement les SQLSTATE 40xxx en HTTP 500.
-- Pour une révision périmée, le client attend un conflit et relit le snapshot.
create or replace function public.liora_save_snapshot(p_expected_revision bigint, p_payload jsonb)
returns table(revision bigint, updated_at timestamptz)
language plpgsql security invoker
set search_path = ''
as $$
begin
  return query
    select s.revision, s.updated_at
    from private.liora_save_snapshot(p_expected_revision, p_payload) as s;
exception when serialization_failure then
  -- Conserver les erreurs SQL natives hors API et les véritables erreurs
  -- de sérialisation. Le code JSON 40001 reste compatible avec les clients.
  if current_setting('request.method', true) is distinct from 'POST'
     or sqlerrm <> 'Snapshot revision conflict' then
    raise;
  end if;
  raise sqlstate 'PGRST' using
    message = '{"code":"40001","message":"Snapshot revision conflict"}',
    detail = '{"status":409,"headers":{}}';
end;
$$;
