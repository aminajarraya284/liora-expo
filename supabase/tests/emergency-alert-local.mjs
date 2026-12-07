// Essai de bout en bout de l'alerte e-mail de la Clé 48 h sur la pile Supabase LOCALE.
// Les e-mails sont capturés par Mailpit : aucun message n'atteint un vrai destinataire.
// Comptes et documents fictifs, supprimés à la fin.
//
//   cd supabase && npx supabase start
//   # functions/.env (ignoré par Git), pour viser le Mailpit de la pile :
//   #   LIORA_ALERT_SMTP_HOST=inbucket
//   #   LIORA_ALERT_SMTP_PORT=1025
//   #   LIORA_ALERT_SMTP_TLS=none
//   #   LIORA_ALERT_SMTP_FROM="LIORA <no-reply@liora.test>"
//   npx supabase functions serve --env-file functions/.env &
//   node --test tests/emergency-alert-local.mjs
//
// L'échec d'envoi est simulé en arrêtant puis relançant le conteneur Mailpit
// (LIORA_LOCAL_MAILPIT_CONTAINER, supabase_inbucket_liora par défaut).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';

const API = process.env.LIORA_LOCAL_SUPABASE_URL ?? 'http://127.0.0.1:54321';
const MAILPIT = process.env.LIORA_LOCAL_MAILPIT_URL ?? 'http://127.0.0.1:54324';
const DB = process.env.LIORA_LOCAL_DB_CONTAINER ?? 'supabase_db_liora';
const MAILPIT_CONTAINER = process.env.LIORA_LOCAL_MAILPIT_CONTAINER ?? 'supabase_inbucket_liora';
for (const url of [API, MAILPIT]) {
  assert.match(url, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/, 'Cet essai ne vise que la pile locale');
}

const status = JSON.parse(execFileSync('npx', ['--yes', 'supabase@3.2.0', 'status', '-o', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
const PUBLISHABLE = status.PUBLISHABLE_KEY;
const SECRET = status.SECRET_KEY ?? status.SERVICE_ROLE_KEY;
assert.ok(PUBLISHABLE && SECRET, 'Clés locales introuvables');
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(API, SECRET, options);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sql = (query) => execFileSync('docker', ['exec', DB, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAtc', query], { encoding: 'utf8' }).trim();
const sha = (value) => createHash('sha256').update(value).digest('hex');

const run = randomUUID().slice(0, 8);
const PASSWORD = 'Essai2026a';
const emails = { owner: `liora-owner-${run}@example.com`, guest: `liora-guest-${run}@example.com`, other: `liora-other-${run}@example.com` };

async function account(email) {
  const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  assert.ifError(error);
  const client = createClient(API, PUBLISHABLE, options);
  const signed = await client.auth.signInWithPassword({ email, password: PASSWORD });
  assert.ifError(signed.error);
  return { id: data.user.id, client, jwt: signed.data.session.access_token };
}
async function rpc(user, name, args = {}) {
  const { data, error } = await user.client.rpc(name, args);
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return data;
}
async function alert(user, requestId) {
  const response = await fetch(`${API}/functions/v1/emergency-alert`, {
    method: 'POST', body: JSON.stringify({ requestId }),
    headers: { Authorization: `Bearer ${user.jwt}`, apikey: PUBLISHABLE, 'Content-Type': 'application/json' },
  });
  return { status: response.status, body: await response.json() };
}
async function mails(to) {
  const response = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}&limit=50`);
  assert.equal(response.status, 200);
  return (await response.json()).messages ?? [];
}
async function waitMails(to, count) {
  for (let i = 0; i < 40; i += 1) {
    const list = await mails(to);
    if (list.length >= count) return list;
    await sleep(250);
  }
  assert.fail(`${count} e-mail(s) attendu(s) pour ${to}`);
}
async function mailpitUp() {
  for (let i = 0; i < 60; i += 1) {
    try { if ((await fetch(`${MAILPIT}/api/v1/info`)).ok) return; } catch { /* redémarrage en cours */ }
    await sleep(500);
  }
  assert.fail('Mailpit ne redémarre pas');
}

test('Clé 48 h : alerte e-mail du propriétaire, délai démarré à l’envoi confirmé, accès fermé en cas d’échec', { timeout: 300_000 }, async (t) => {
  const owner = await account(emails.owner);
  const guest = await account(emails.guest);
  const other = await account(emails.other);
  t.after(async () => {
    try { execFileSync('docker', ['start', MAILPIT_CONTAINER], { stdio: 'ignore' }); } catch { /* déjà démarré */ }
    for (const user of [owner, guest, other]) await admin.auth.admin.deleteUser(user.id);
  });

  // Données fictives : un proche et un document synchronisé.
  await rpc(owner, 'liora_save_snapshot', { p_expected_revision: 0, p_payload: { v: 1, changeId: randomUUID(), data: {
    profile: { firstName: 'Marie', lastName: 'Exemple' },
    proches: [{ id: 'proche-1', name: 'Camille Exemple' }],
    docs: [{ id: 'doc-1', name: 'Attestation fictive', kind: 'PDF', size: 3, date: '2026-12-07', uri: `cloud:${owner.id}/${randomUUID()}.bin` }],
  } } });
  const code = (n) => `${run}${n}`.padEnd(32, '0').toUpperCase();
  const createKey = (n) => rpc(owner, 'liora_emergency_create', { p_id: randomUUID(), p_proche_id: 'proche-1', p_recipient_email: emails.guest, p_document_ids: ['doc-1'], p_code_hash: sha(code(n)) });
  const reason = 'Hospitalisation fictive : besoin de l’attestation';

  await t.test('envoi confirmé : un e-mail au propriétaire, puis 48 heures de délai', async () => {
    await createKey(1);
    const request = await rpc(guest, 'liora_emergency_request', { p_code_hash: sha(code(1)), p_reason: reason });
    assert.equal(request.status, 'notifying');
    assert.equal(request.opensAt, null);
    await assert.rejects(rpc(guest, 'liora_emergency_alert_result', { p_request_id: request.id, p_claim: randomUUID(), p_sent: true }));
    assert.deepEqual(await alert(other, request.id), { status: 200, body: { alert: 'unavailable' } });

    assert.deepEqual(await alert(guest, request.id), { status: 200, body: { alert: 'sent' } });
    const [message] = await waitMails(emails.owner, 1);
    assert.equal(message.Subject, 'LIORA : une demande d’accès d’urgence attend votre réponse');
    assert.equal(message.From.Address, 'no-reply@liora.test');
    const full = await (await fetch(`${MAILPIT}/api/v1/message/${message.ID}`)).json();
    assert.match(full.Text, /Bonjour Marie,/);
    assert.match(full.Text, /Camille Exemple a demandé l’accès d’urgence/);
    assert.ok(!full.Text.includes('Hospitalisation'), 'Le motif reste dans Liora');
    assert.equal((await mails(emails.guest)).length, 0);

    const listed = (await rpc(owner, 'liora_emergency_list')).requests.find((item) => item.id === request.id);
    assert.equal(listed.status, 'waiting');
    assert.equal(Date.parse(listed.opensAt) - Date.parse(listed.alertSentAt), 48 * 3600_000);
    assert.equal(Date.parse(listed.expiresAt) - Date.parse(listed.opensAt), 24 * 3600_000);
    assert.ok(Date.parse(listed.alertSentAt) >= Date.parse(message.Created) - 1000, 'Le délai démarre après l’envoi');

    assert.deepEqual(await alert(guest, request.id), { status: 200, body: { alert: 'sent' } });
    await sleep(1000);
    assert.equal((await mails(emails.owner)).length, 1, 'Aucun second e-mail');
    await assert.rejects(rpc(guest, 'liora_emergency_documents', { p_request_id: request.id }));
  });

  await t.test('échec SMTP : aucun délai, accès fermé, nouvel essai possible', async () => {
    await createKey(2);
    const request = await rpc(guest, 'liora_emergency_request', { p_code_hash: sha(code(2)), p_reason: reason });
    execFileSync('docker', ['stop', MAILPIT_CONTAINER], { stdio: 'ignore' });
    try {
      assert.deepEqual(await alert(guest, request.id), { status: 200, body: { alert: 'failed' } });
    } finally {
      execFileSync('docker', ['start', MAILPIT_CONTAINER], { stdio: 'ignore' });
    }
    await mailpitUp();
    let listed = (await rpc(owner, 'liora_emergency_list')).requests.find((item) => item.id === request.id);
    assert.equal(listed.status, 'alert_failed');
    assert.equal(listed.opensAt, null);
    // Même très longtemps après la demande, l'accès ne s'ouvre pas sans alerte confirmée.
    sql(`update private.liora_emergency_requests set requested_at=now()-interval '10 days' where id='${request.id}'`);
    await assert.rejects(rpc(guest, 'liora_emergency_documents', { p_request_id: request.id }));
    assert.deepEqual(await alert(guest, request.id), { status: 200, body: { alert: 'busy' } }, 'Un essai par minute');

    sql(`update private.liora_emergency_requests set alert_failed_at=now()-interval '61 seconds' where id='${request.id}'`);
    const before = (await mails(emails.owner)).length;
    assert.deepEqual(await alert(guest, request.id), { status: 200, body: { alert: 'sent' } });
    await waitMails(emails.owner, before + 1);
    listed = (await rpc(owner, 'liora_emergency_list')).requests.find((item) => item.id === request.id);
    assert.equal(listed.status, 'waiting');
    assert.equal(Date.parse(listed.opensAt) - Date.parse(listed.alertSentAt), 48 * 3600_000);
  });
});
