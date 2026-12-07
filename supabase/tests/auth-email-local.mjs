// Essai de bout en bout des e-mails à code sur la pile Supabase LOCALE.
// Les e-mails sont capturés par Mailpit : aucun message n'atteint un vrai destinataire.
//
//   cd supabase && npx supabase start
//   node --test tests/auth-email-local.mjs
//
// Variables facultatives : LIORA_LOCAL_SUPABASE_URL (http://127.0.0.1:54321),
// LIORA_LOCAL_MAILPIT_URL (http://127.0.0.1:54324), LIORA_LOCAL_DB_CONTAINER (supabase_db_liora).
// Durée : environ 3 minutes, car le délai entre deux envois (max_frequency) est respecté.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';

const API = process.env.LIORA_LOCAL_SUPABASE_URL ?? 'http://127.0.0.1:54321';
const MAILPIT = process.env.LIORA_LOCAL_MAILPIT_URL ?? 'http://127.0.0.1:54324';
const DB = process.env.LIORA_LOCAL_DB_CONTAINER ?? 'supabase_db_liora';
const RESEND_WAIT_MS = 61_000;

for (const url of [API, MAILPIT]) {
  assert.match(url, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/, 'Cet essai ne vise que la pile locale');
}

function localKey() {
  const status = JSON.parse(execFileSync('npx', ['--yes', 'supabase@3.2.0', 'status', '-o', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  assert.ok(status.PUBLISHABLE_KEY?.startsWith('sb_publishable_'), 'Clé publique locale introuvable');
  return status.PUBLISHABLE_KEY;
}

const KEY = process.env.LIORA_LOCAL_PUBLISHABLE_KEY ?? localKey();
const client = () => createClient(API, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Requête SQL sur la base locale, pour simuler l'expiration d'un code. */
function sql(query) {
  execFileSync('docker', ['exec', DB, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAtc', query], { stdio: ['ignore', 'pipe', 'pipe'] });
}

async function messages(to) {
  const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}&limit=50`);
  assert.equal(res.status, 200);
  const body = await res.json();
  return body.messages ?? [];
}

/** Attend le n-ième e-mail reçu par cette adresse et renvoie son code et ses en-têtes. */
async function nthMail(to, n) {
  for (let i = 0; i < 40; i++) {
    const list = await messages(to);
    if (list.length >= n) {
      const sorted = [...list].sort((a, b) => Date.parse(a.Created) - Date.parse(b.Created));
      const res = await fetch(`${MAILPIT}/api/v1/message/${sorted[n - 1].ID}`);
      const mail = await res.json();
      const match = /<strong>(\d+)<\/strong>/.exec(mail.HTML ?? '');
      assert.ok(match, 'Code absent du modèle');
      return { code: match[1], subject: mail.Subject, from: mail.From?.Address, fromName: mail.From?.Name, html: mail.HTML, count: list.length };
    }
    await sleep(250);
  }
  assert.fail(`E-mail n°${n} non reçu pour ${to}`);
}

const PASSWORD = 'Essai2026a';
const NEW_PASSWORD = 'Nouveau2026b';
const run = randomUUID().slice(0, 8);
const main = `liora-otp-${run}@example.com`;
const expiring = `liora-otp-exp-${run}@example.com`;

test('codes e-mail : inscription, renvoi, connexion, mot de passe oublié, codes faux ou expirés', { timeout: 600_000 }, async (t) => {
  await t.test('inscription : un code à 6 chiffres arrive avec le bon modèle', async () => {
    const res = await client().auth.signUp({ email: main, password: PASSWORD, options: { data: { first_name: 'Essai' } } });
    assert.equal(res.error, null);
    assert.ok(res.data.user);
    assert.equal(res.data.session, null, 'La confirmation de l’adresse doit être exigée');
    const mail = await nthMail(main, 1);
    assert.match(mail.code, /^\d{6}$/);
    assert.equal(mail.subject, 'Votre code de confirmation LIORA');
    assert.equal(mail.from, 'no-reply@liora.test');
    assert.equal(mail.fromName, 'LIORA');
    assert.match(mail.html, /valable 15 minutes/);
  });

  await t.test('connexion refusée tant que l’adresse n’est pas confirmée', async () => {
    const res = await client().auth.signInWithPassword({ email: main, password: PASSWORD });
    assert.equal(res.error?.code, 'email_not_confirmed');
  });

  await t.test('code incorrect refusé', async () => {
    const { code } = await nthMail(main, 1);
    const wrong = code === '000000' ? '111111' : '000000';
    const res = await client().auth.verifyOtp({ email: main, token: wrong, type: 'signup' });
    assert.ok(res.error, 'Un code faux doit être refusé');
    assert.equal(res.data.session, null);
  });

  await t.test('renvoi trop rapproché refusé par max_frequency', async () => {
    const res = await client().auth.resend({ type: 'signup', email: main });
    assert.equal(res.error?.code, 'over_email_send_rate_limit');
    assert.equal((await messages(main)).length, 1);
  });

  await t.test('renvoi du code après le délai : seul le nouveau code est valable', async () => {
    await sleep(RESEND_WAIT_MS);
    const first = await nthMail(main, 1);
    const res = await client().auth.resend({ type: 'signup', email: main });
    assert.equal(res.error, null);
    const second = await nthMail(main, 2);
    assert.notEqual(second.code, first.code);
    const old = await client().auth.verifyOtp({ email: main, token: first.code, type: 'signup' });
    assert.ok(old.error, 'L’ancien code doit être refusé après un renvoi');
    const ok = await client().auth.verifyOtp({ email: main, token: second.code, type: 'signup' });
    assert.equal(ok.error, null);
    assert.ok(ok.data.session, 'La confirmation ouvre une session');
    assert.equal(ok.data.user?.email, main);
    const reused = await client().auth.verifyOtp({ email: main, token: second.code, type: 'signup' });
    assert.ok(reused.error, 'Un code ne sert qu’une fois');
  });

  await t.test('connexion après confirmation', async () => {
    const res = await client().auth.signInWithPassword({ email: main, password: PASSWORD });
    assert.equal(res.error, null);
    assert.ok(res.data.session);
  });

  await t.test('code d’inscription expiré refusé', async () => {
    const res = await client().auth.signUp({ email: expiring, password: PASSWORD });
    assert.equal(res.error, null);
    const { code } = await nthMail(expiring, 1);
    sql(`update auth.users set confirmation_sent_at = now() - interval '16 minutes' where email = '${expiring}'`);
    const late = await client().auth.verifyOtp({ email: expiring, token: code, type: 'signup' });
    assert.equal(late.error?.code, 'otp_expired');
    assert.equal(late.data.session, null);
  });

  let recoveryFirst;
  await t.test('mot de passe oublié : code de réinitialisation reçu', async () => {
    const res = await client().auth.resetPasswordForEmail(main);
    assert.equal(res.error, null);
    recoveryFirst = await nthMail(main, 3);
    assert.match(recoveryFirst.code, /^\d{6}$/);
    assert.equal(recoveryFirst.subject, 'Votre code de réinitialisation LIORA');
    const wrong = recoveryFirst.code === '000000' ? '111111' : '000000';
    const bad = await client().auth.verifyOtp({ email: main, token: wrong, type: 'recovery' });
    assert.ok(bad.error, 'Un code de réinitialisation faux doit être refusé');
  });

  await t.test('renvoi du code de réinitialisation, nouveau mot de passe et connexion', async () => {
    const early = await client().auth.resetPasswordForEmail(main);
    assert.equal(early.error?.code, 'over_email_send_rate_limit');
    await sleep(RESEND_WAIT_MS);
    const again = await client().auth.resetPasswordForEmail(main);
    assert.equal(again.error, null);
    const second = await nthMail(main, 4);
    assert.notEqual(second.code, recoveryFirst.code);
    const old = await client().auth.verifyOtp({ email: main, token: recoveryFirst.code, type: 'recovery' });
    assert.ok(old.error, 'L’ancien code de réinitialisation doit être refusé');

    const session = client();
    const verified = await session.auth.verifyOtp({ email: main, token: second.code, type: 'recovery' });
    assert.equal(verified.error, null);
    const changed = await session.auth.updateUser({ password: NEW_PASSWORD });
    assert.equal(changed.error, null);
    await session.auth.signOut({ scope: 'local' });

    const oldLogin = await client().auth.signInWithPassword({ email: main, password: PASSWORD });
    assert.equal(oldLogin.error?.code, 'invalid_credentials');
    const newLogin = await client().auth.signInWithPassword({ email: main, password: NEW_PASSWORD });
    assert.equal(newLogin.error, null);
    assert.ok(newLogin.data.session);
  });

  await t.test('code de réinitialisation expiré refusé', async () => {
    await sleep(RESEND_WAIT_MS);
    const res = await client().auth.resetPasswordForEmail(main);
    assert.equal(res.error, null);
    const { code } = await nthMail(main, 5);
    sql(`update auth.users set recovery_sent_at = now() - interval '16 minutes' where email = '${main}'`);
    const late = await client().auth.verifyOtp({ email: main, token: code, type: 'recovery' });
    assert.equal(late.error?.code, 'otp_expired');
    const login = await client().auth.signInWithPassword({ email: main, password: NEW_PASSWORD });
    assert.equal(login.error, null, 'Le mot de passe reste inchangé');
  });

  t.after(() => {
    sql(`delete from auth.users where email in ('${main}', '${expiring}')`);
  });
});
