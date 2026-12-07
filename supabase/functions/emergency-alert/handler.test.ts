// Les doublures implémentent des dépendances asynchrones sans attente réelle.
// deno-lint-ignore-file require-await
import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import { test } from 'node:test';
import { alertEmail, createEmergencyAlertHandler, type ClaimResult, type EmergencyAlertDependencies } from './handler.ts';
import { formatMessage, sendMail, type SmtpDialer, type SmtpSettings, type SmtpSocket } from './smtp.ts';

const RECIPIENT = '22222222-2222-4222-8222-222222222222';
const REQUEST = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const NOW = new Date('2026-12-07T10:00:00Z');
const SEND: ClaimResult = { state: 'send', ownerEmail: 'owner@example.invalid', ownerFirstName: 'Marie', procheName: 'Camille Exemple', requestedAt: '2026-12-07T09:59:00Z' };
const req = (body: unknown = { requestId: REQUEST }, headers: Record<string, string> = {}) => new Request('https://example.invalid/emergency-alert', {
  method: 'POST', headers: { Authorization: 'Bearer fake-user-jwt', 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});

function fixture(overrides: Partial<EmergencyAlertDependencies> = {}, claim: ClaimResult = SEND) {
  const calls: string[] = [];
  const sent: Parameters<EmergencyAlertDependencies['send']>[0][] = [];
  const deps: EmergencyAlertDependencies = {
    authenticate: async () => ({ id: RECIPIENT }),
    claim: async (id, user) => { calls.push(`claim:${id}:${user}`); return claim; },
    result: async (id, ok) => { calls.push(`result:${id}:${ok}`); return { status: ok ? 'waiting' : 'alert_failed', opensAt: ok ? '2026-12-09T10:00:01Z' : null }; },
    send: async (message) => { calls.push('send'); sent.push(message); },
    now: () => NOW,
    newId: () => 'message-id',
    timeZone: 'Europe/Paris',
    senderDomain: 'liora.example.invalid',
    ...overrides,
  };
  return { calls, sent, handle: createEmergencyAlertHandler(deps) };
}

test('alerte : le délai n’est enregistré qu’après l’envoi accepté par le serveur SMTP', async () => {
  const { handle, calls, sent } = fixture();
  const response = await handle(req());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'waiting', opensAt: '2026-12-09T10:00:01Z' });
  assert.deepEqual(calls, [`claim:${REQUEST}:${RECIPIENT}`, 'send', `result:${REQUEST}:true`]);
  assert.equal(sent[0].to, 'owner@example.invalid');
  assert.equal(sent[0].messageId, 'message-id@liora.example.invalid');
  assert.match(sent[0].text, /Camille Exemple a utilisé la Clé d’urgence/);
  assert.match(sent[0].text, /mercredi 9 décembre 2026 à 11:00/, '48 h après l’envoi, heure de Paris');
  assert.doesNotMatch(sent[0].text, /Hospitalisation|mutuelle/i, 'Ni motif ni document dans l’e-mail');
});

test('échec SMTP : échec enregistré, aucun démarrage du délai', async () => {
  const { handle, calls } = fixture({ send: async () => { calls.push('send'); throw new Error('550 refusé'); } });
  const response = await handle(req());
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: 'alert_failed' });
  assert.deepEqual(calls, [`claim:${REQUEST}:${RECIPIENT}`, 'send', `result:${REQUEST}:false`]);
});

test('confirmation impossible à enregistrer après envoi : réponse non confirmée, pas d’échec masquant l’envoi', async () => {
  const calls: string[] = [];
  const { handle } = fixture({
    send: async () => { calls.push('send'); },
    result: async (_id, ok) => { calls.push(`result:${ok}`); throw new Error('db down'); },
  });
  const response = await handle(req());
  assert.equal(response.status, 500);
  assert.deepEqual(calls, ['send', 'result:true']);
});

test('états sans envoi : demande inconnue, envoi en cours, essais épuisés, propriétaire sans adresse, déjà alerté', async () => {
  const cases: [ClaimResult, number][] = [
    [{ state: 'unavailable' }, 404], [{ state: 'busy' }, 409], [{ state: 'exhausted' }, 429],
    [{ state: 'no_owner_email' }, 502], [{ state: 'done', status: 'waiting' }, 200],
  ];
  for (const [claim, status] of cases) {
    const { handle, calls } = fixture({}, claim);
    assert.equal((await handle(req())).status, status, claim.state);
    assert.deepEqual(calls, [`claim:${REQUEST}:${RECIPIENT}`], `${claim.state} : aucun e-mail`);
  }
});

test('sans session valide ou avec un corps inattendu, rien n’est réservé ni envoyé', async () => {
  const { handle, calls } = fixture({ authenticate: async () => null });
  assert.equal((await handle(req())).status, 401);
  assert.equal((await handle(req(undefined, { Authorization: '' }))).status, 401);
  const other = fixture();
  assert.equal((await other.handle(req({ requestId: 'not-a-uuid' }))).status, 400);
  assert.equal((await other.handle(req({ requestId: REQUEST, recipientId: RECIPIENT }))).status, 400);
  assert.equal((await other.handle(req({ requestId: REQUEST }, { 'Content-Type': 'text/plain' }))).status, 415);
  assert.equal((await other.handle(new Request('https://example.invalid', { method: 'GET' }))).status, 405);
  assert.deepEqual([...calls, ...other.calls], []);
});

test('le texte reste sur une ligne pour les noms contenant des retours à la ligne', () => {
  const mail = alertEmail({ ownerFirstName: 'Marie\r\nBcc: x', procheName: 'Camille\nX', requestedAt: NOW.toISOString(), opensAt: NOW, timeZone: 'UTC' });
  assert.match(mail.text, /^Bonjour Marie Bcc: x,$/m);
  assert.match(mail.text, /^Camille X a utilisé/m);
});

// --- Client SMTP ---------------------------------------------------------------

const SETTINGS: SmtpSettings = {
  host: 'smtp.example.invalid', port: 2525, security: 'starttls', username: 'fake-user', password: 'fake-pass',
  sender: 'alertes@liora.example.invalid', senderName: 'LIORA', heloName: 'liora.example.invalid',
};
const MESSAGE = { to: 'owner@example.invalid', subject: 'Liora : demande d’accès d’urgence', text: 'Bonjour,\n.\nAccès à 11:00.', messageId: 'id@liora.example.invalid', date: NOW };

/** Serveur SMTP TCP local scripté : chaque réponse est choisie par le test. */
async function smtpServer(script: (command: string) => string | null, onData?: (data: string) => void) {
  const commands: string[] = [];
  const server = createServer((socket: Socket) => {
    let buffer = '';
    let data = false;
    socket.write('220 fake.example.invalid ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (data) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          onData?.(buffer.slice(0, end));
          buffer = buffer.slice(end + 5);
          data = false;
          commands.push('<message>');
          const reply = script('<message>');
          if (reply === null) { socket.destroy(); return; }
          if (reply !== 'SILENT') socket.write(`${reply}\r\n`);
          continue;
        }
        const end = buffer.indexOf('\r\n');
        if (end === -1) return;
        const command = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        commands.push(command);
        const reply = script(command);
        if (reply === null) { socket.destroy(); return; }
        if (command === 'DATA' && reply.startsWith('354')) data = true;
        socket.write(`${reply}\r\n`);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const upgrades: string[] = [];
  const dialer: SmtpDialer = {
    async connect(_host, _port, tls) {
      assert.equal(tls, false);
      const { connect } = await import('node:net');
      const socket = connect(port, '127.0.0.1');
      await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
      return nodeSocket(socket);
    },
    // Le test vérifie la séquence STARTTLS ; le chiffrement réel est fourni par Deno.startTls.
    async startTls(socket, host) { upgrades.push(host); return socket; },
  };
  return { commands, dialer, upgrades, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

function nodeSocket(socket: Socket): SmtpSocket {
  const queue: Buffer[] = [];
  let ended = false;
  let wake: (() => void) | null = null;
  socket.on('data', (chunk: Buffer) => { queue.push(chunk); wake?.(); });
  socket.on('close', () => { ended = true; wake?.(); });
  return {
    async read(target) {
      while (!queue.length && !ended) await new Promise<void>((resolve) => { wake = resolve; });
      wake = null;
      const chunk = queue.shift();
      if (!chunk) return null;
      const size = Math.min(chunk.length, target.length);
      target.set(chunk.subarray(0, size));
      if (size < chunk.length) queue.unshift(chunk.subarray(size));
      return size;
    },
    async write(data) { socket.write(data); return data.length; },
    close() { socket.destroy(); },
  };
}

const standard = (command: string): string | null => {
  if (command.startsWith('EHLO')) return '250-fake.example.invalid\r\n250-STARTTLS\r\n250 AUTH PLAIN LOGIN';
  if (command === 'STARTTLS') return '220 Go ahead';
  if (command.startsWith('AUTH PLAIN')) return '235 OK';
  if (command.startsWith('MAIL FROM') || command.startsWith('RCPT TO')) return '250 OK';
  if (command === 'DATA') return '354 End with .';
  if (command === '<message>') return '250 Queued';
  if (command === 'QUIT') return '221 Bye';
  return '500 ?';
};

test('SMTP : STARTTLS, authentification, enveloppe puis 250 final', async () => {
  let message = '';
  const server = await smtpServer(standard, (data) => { message = data; });
  try {
    await sendMail({ ...SETTINGS }, server.dialer, MESSAGE, 5000);
    assert.deepEqual(server.upgrades, ['smtp.example.invalid']);
    assert.deepEqual(server.commands, [
      'EHLO liora.example.invalid', 'STARTTLS', 'EHLO liora.example.invalid',
      `AUTH PLAIN ${Buffer.from('\0fake-user\0fake-pass').toString('base64')}`,
      'MAIL FROM:<alertes@liora.example.invalid>', 'RCPT TO:<owner@example.invalid>', 'DATA', '<message>', 'QUIT',
    ]);
    const [headers, body] = message.split('\r\n\r\n');
    assert.match(headers, /^To: <owner@example\.invalid>$/m);
    assert.match(headers, /^Subject: =\?UTF-8\?B\?/m);
    assert.equal(Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8'), 'Bonjour,\r\n.\r\nAccès à 11:00.');
  } finally { await server.close(); }
});

test('SMTP : un refus ou une coupure avant le 250 final est un échec', async () => {
  const failures: ((command: string) => string | null)[] = [
    (command) => command === '<message>' ? '554 Rejected' : standard(command),
    (command) => command.startsWith('RCPT') ? '550 No such user' : standard(command),
    (command) => command.startsWith('AUTH') ? '535 Bad credentials' : standard(command),
    (command) => command === '<message>' ? null : standard(command),
    (command) => command.startsWith('EHLO') ? '250-fake\r\n250 AUTH PLAIN' : standard(command),
  ];
  for (const script of failures) {
    const server = await smtpServer(script);
    try { await assert.rejects(sendMail(SETTINGS, server.dialer, MESSAGE, 5000)); }
    finally { await server.close(); }
  }
});

test('SMTP : délai dépassé, adresse invalide et SMTP en clair hors local sont refusés', async () => {
  const server = await smtpServer((command) => command === '<message>' ? 'SILENT' : standard(command));
  try { await assert.rejects(sendMail(SETTINGS, server.dialer, MESSAGE, 300), /Délai SMTP/); }
  finally { await server.close(); }
  const never: SmtpDialer = { connect: async () => { throw new Error('ne doit pas se connecter'); }, startTls: async (socket) => socket };
  await assert.rejects(sendMail(SETTINGS, never, { ...MESSAGE, to: 'owner@example.invalid>\r\nRCPT TO:<x@y.z' }), /Adresse/);
  await assert.rejects(sendMail({ ...SETTINGS, security: 'none' }, never, MESSAGE), /locaux/);
});

test('MIME : en-têtes sans injection et nom d’expéditeur encodé', () => {
  const formatted = formatMessage({ sender: 'a@liora.example.invalid', senderName: 'LIORA "Alertes"\r\nBcc: x' }, { ...MESSAGE, subject: 'Objet\r\nBcc: x@y.z' });
  const headers = formatted.split('\r\n\r\n')[0];
  assert.doesNotMatch(headers, /^Bcc:/m);
  assert.match(headers, /^From: "LIORA Alertes Bcc: x" <a@liora\.example\.invalid>$/m);
});
