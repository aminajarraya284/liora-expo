/** Mise à niveau d'une base qui contient déjà des demandes (projet d'essai liora-essai). */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const OWNER = '11111111-1111-4111-8111-111111111111';
const GUEST = '22222222-2222-4222-8222-222222222222';
const migration = (name) => readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8');

test('les demandes en attente sans alerte voient leur délai suspendu ; les autres sont conservées', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create schema storage;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
      create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id) on delete cascade,not_after timestamptz);
      create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt()->>'sub','')::uuid $$;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid default gen_random_uuid() primary key,bucket_id text references storage.buckets(id),name text,unique(bucket_id,name));
      create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1] $$;
      create function storage.allow_only_operation(operation text) returns boolean language sql stable as $$ select false $$;
      alter table storage.objects enable row level security;
    `);
    await db.exec(await migration('20261116195329_liora_cloud_trial.sql'));
    await db.exec(await migration('20261117211538_liora_emergency_keys.sql'));
    await db.exec(`
      insert into auth.users(id,email,email_confirmed_at) values ('${OWNER}','owner@example.invalid',now()),('${GUEST}','guest@example.invalid',now());
      insert into private.liora_emergency_keys(id,owner_id,proche_id,proche_name,recipient_email,document_ids,code_hash) values
        ('aaaaaaaa-0000-4000-8000-000000000001','${OWNER}','p','Camille','guest@example.invalid','{d}','${'a'.repeat(64)}'),
        ('aaaaaaaa-0000-4000-8000-000000000002','${OWNER}','p','Camille','guest@example.invalid','{d}','${'b'.repeat(64)}'),
        ('aaaaaaaa-0000-4000-8000-000000000003','${OWNER}','p','Camille','guest@example.invalid','{d}','${'c'.repeat(64)}');
      insert into private.liora_emergency_requests(id,key_id,recipient_id,reason) values
        ('bbbbbbbb-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','${GUEST}','En attente');
      insert into private.liora_emergency_requests(id,key_id,recipient_id,reason,requested_at,opens_at,expires_at) values
        ('bbbbbbbb-0000-4000-8000-000000000002','aaaaaaaa-0000-4000-8000-000000000002','${GUEST}','Échue',now()-interval '3 days',now()-interval '1 day',now()+interval '1 day');
      insert into private.liora_emergency_requests(id,key_id,recipient_id,reason,denied_at) values
        ('bbbbbbbb-0000-4000-8000-000000000003','aaaaaaaa-0000-4000-8000-000000000003','${GUEST}','Refusée',now());
    `);
    await db.exec(await migration('20261207120000_liora_emergency_owner_alert.sql'));
    const rows = (await db.query('select reason, opens_at is null as suspended, expires_at is null as no_expiry from private.liora_emergency_requests order by id')).rows;
    assert.deepEqual(rows, [
      { reason: 'En attente', suspended: true, no_expiry: true },
      { reason: 'Échue', suspended: false, no_expiry: false },
      { reason: 'Refusée', suspended: false, no_expiry: false },
    ]);
    // Une nouvelle demande n'a plus de délai par défaut.
    await db.exec(`delete from private.liora_emergency_requests where id='bbbbbbbb-0000-4000-8000-000000000003'`);
    const inserted = await db.query(`insert into private.liora_emergency_requests(key_id,recipient_id,reason) values('aaaaaaaa-0000-4000-8000-000000000003','${GUEST}','Nouvelle') returning opens_at, expires_at`);
    assert.deepEqual(inserted.rows, [{ opens_at: null, expires_at: null }]);
    await assert.rejects(db.query(`update private.liora_emergency_requests set opens_at=now() where reason='Nouvelle'`), /liora_emergency_requests_window/);
  } finally { await db.close(); }
});
