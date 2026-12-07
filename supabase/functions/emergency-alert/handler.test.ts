// Les doublures implémentent des dépendances asynchrones sans attente réelle.
// deno-lint-ignore-file require-await
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type AlertClaim, alertMessage, createEmergencyAlertHandler, type EmergencyAlertDependencies } from './handler.ts';

const UID = '22222222-2222-4222-8222-222222222222';
const REQUEST = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const CLAIM = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const NOW = new Date('2026-12-07T10:00:00Z');
const claimed: AlertClaim = {
  state: 'claimed', claim: CLAIM, ownerEmail: 'owner@example.invalid', ownerFirstName: 'Marie',
  procheName: 'Camille\r\nBcc: victim@example.invalid', requestedAt: NOW.toISOString(),
};
const req = (body: unknown = { requestId: REQUEST }, headers: Record<string, string> = {}) => new Request('https://example.invalid/emergency-alert', {
  method: 'POST', headers: { Authorization: 'Bearer fake-user-jwt', 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});

function fixture(overrides: Partial<EmergencyAlertDependencies> = {}) {
  const calls: string[] = [];
  const sent: { to: string; subject: string; text: string }[] = [];
  const deps: EmergencyAlertDependencies = {
    authenticate: async () => ({ id: UID }),
    claim: async (id, recipient) => { calls.push(`claim:${id}:${recipient}`); return claimed; },
    send: async (message) => { calls.push(`send:${message.to}`); sent.push(message); },
    result: async (id, claim, ok) => { calls.push(`result:${id}:${claim}:${ok}`); return { state: ok ? 'sent' : 'failed' }; },
    now: () => NOW,
    ...overrides,
  };
  return { calls, sent, handle: createEmergencyAlertHandler(deps) };
}

test('alerte : envoi au propriétaire puis enregistrement de l’envoi confirmé', async () => {
  const { handle, calls, sent } = fixture();
  const response = await handle(req());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { alert: 'sent' });
  assert.deepEqual(calls, [`claim:${REQUEST}:${UID}`, 'send:owner@example.invalid', `result:${REQUEST}:${CLAIM}:true`]);
  assert.equal(sent[0].subject, 'LIORA : une demande d’accès d’urgence attend votre réponse');
  assert.match(sent[0].text, /Bonjour Marie,/);
  assert.match(sent[0].text, /mercredi 9 décembre 2026 à 11:00 \(heure de Paris\)/);
  assert.ok(!/\r|\nBcc/.test(sent[0].text.split('\n')[2]), 'Le nom du proche ne peut pas injecter de ligne');
});

test('un échec SMTP est enregistré comme échec : aucun délai ne démarre', async () => {
  const { handle, calls } = fixture({ send: async () => { throw new Error('535 authentication failed for secret-user'); } });
  const response = await handle(req());
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body, { alert: 'failed' });
  assert.ok(!JSON.stringify(body).includes('secret-user'));
  assert.deepEqual(calls, [`claim:${REQUEST}:${UID}`, `result:${REQUEST}:${CLAIM}:false`]);
});

test('sans réservation, aucun e-mail n’est envoyé', async () => {
  for (const state of ['sent', 'not_needed', 'busy', 'exhausted', 'unavailable'] as const) {
    const { handle, calls } = fixture({ claim: async () => ({ state }) });
    assert.deepEqual(await (await handle(req())).json(), { alert: state });
    assert.deepEqual(calls, []);
  }
  const { handle } = fixture({ claim: async () => ({ state: 'no_owner_email' }) });
  assert.deepEqual(await (await handle(req())).json(), { alert: 'failed' });
});

test('envoi accepté mais enregistrement perdu : signalé comme non confirmé', async () => {
  const stale = fixture({ result: async () => ({ state: 'stale' }) });
  assert.deepEqual(await (await stale.handle(req())).json(), { alert: 'unconfirmed' });
  const down = fixture({ result: async () => { throw new Error('database down'); } });
  const response = await down.handle(req());
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'alert_unavailable' });
});

test('authentification, méthode et corps strictement vérifiés', async () => {
  const { handle, calls } = fixture({ authenticate: async () => null });
  assert.equal((await handle(req())).status, 401);
  assert.equal((await handle(req({}, { Authorization: '' }))).status, 401);
  assert.deepEqual(calls, []);
  const valid = fixture();
  assert.equal((await valid.handle(new Request('https://example.invalid', { method: 'GET' }))).status, 405);
  assert.equal((await valid.handle(new Request('https://example.invalid', { method: 'OPTIONS' }))).status, 204);
  assert.equal((await valid.handle(req({ requestId: 'not-a-uuid' }))).status, 400);
  assert.equal((await valid.handle(req({ requestId: REQUEST, recipientId: 'victim' }))).status, 400);
  assert.equal((await valid.handle(req({ requestId: REQUEST, pad: 'x'.repeat(600) }))).status, 413);
  assert.equal((await valid.handle(req({ requestId: REQUEST }, { 'Content-Type': 'text/plain' }))).status, 415);
  assert.deepEqual(valid.calls, []);
});

test('le message ne contient ni document, ni motif, ni code', () => {
  const message = alertMessage({ ...claimed, procheName: '', ownerFirstName: '' }, NOW);
  assert.match(message.text, /^Bonjour,\n/);
  assert.match(message.text, /Votre proche a demandé/);
  assert.ok(!/motif :|code/i.test(message.text.replace('lire le motif', '')));
});
