import { type MailMessage, SmtpError } from './smtp.ts';

export type ClaimResult =
  | { state: 'send'; ownerEmail: string; ownerFirstName: string; procheName: string; requestedAt: string }
  | { state: 'done'; status: string }
  | { state: 'busy' | 'exhausted' | 'no_owner_email' | 'unavailable' };

/** Les clients administrateur et la connexion SMTP sont fournis par index.ts, jamais par l'app. */
export type EmergencyAlertDependencies = {
  authenticate(jwt: string): Promise<{ id: string } | null>;
  claim(requestId: string, recipientId: string): Promise<ClaimResult>;
  result(requestId: string, sent: boolean): Promise<{ status: string; opensAt: string | null }>;
  send(message: MailMessage): Promise<void>;
  now(): Date;
  newId(): string;
  timeZone: string;
  senderDomain: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const respond = (status: number, body: unknown) => Response.json(body, {
  status,
  headers: { ...CORS, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});

const clean = (value: string, max: number) => Array.from(value, (char) => {
  const code = char.charCodeAt(0);
  return code < 32 || code === 127 ? ' ' : char;
}).join('').replace(/ {2,}/g, ' ').trim().slice(0, max);

/** Texte de l'alerte : ni motif, ni documents, ni code. Le détail reste dans l'application. */
export function alertEmail(input: { ownerFirstName: string; procheName: string; requestedAt: string; opensAt: Date; timeZone: string }) {
  const format = (date: Date) => new Intl.DateTimeFormat('fr-FR', {
    timeZone: input.timeZone, dateStyle: 'full', timeStyle: 'short',
  }).format(date);
  const name = clean(input.ownerFirstName, 80);
  const proche = clean(input.procheName, 120) || 'Votre proche';
  return {
    subject: 'Liora : demande d’accès d’urgence à examiner',
    text: [
      name ? `Bonjour ${name},` : 'Bonjour,',
      '',
      `${proche} a utilisé la Clé d’urgence que vous lui avez confiée dans Liora (demande du ${format(new Date(input.requestedAt))}).`,
      '',
      `Sans refus de votre part, l’accès aux documents que vous avez choisis s’ouvrira automatiquement au plus tôt le ${format(input.opensAt)}, soit 48 heures après l’envoi de cet e-mail, pour une durée de 24 heures.`,
      '',
      'Pour consulter le motif, refuser ou autoriser la demande : ouvrez Liora, puis Clé d’urgence.',
      'Si vous ne reconnaissez pas cette demande, refusez-la et révoquez la clé depuis l’application.',
      '',
      `Heures indiquées pour le fuseau ${input.timeZone}.`,
      'Message automatique envoyé par Liora. Ne répondez pas à cet e-mail.',
    ].join('\n'),
  };
}

export function createEmergencyAlertHandler(deps: EmergencyAlertDependencies) {
  return async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (request.method !== 'POST') return respond(405, { error: 'method_not_allowed' });
    const match = /^Bearer ([^\s]+)$/.exec(request.headers.get('authorization') ?? '');
    if (!match) return respond(401, { error: 'unauthorized' });
    if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return respond(415, { error: 'invalid_request' });

    let requestId: string;
    try {
      const raw = await request.text();
      if (raw.length > 512) return respond(413, { error: 'invalid_request' });
      const body = JSON.parse(raw) as unknown;
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => key !== 'requestId')) return respond(400, { error: 'invalid_request' });
      const value = (body as { requestId?: unknown }).requestId;
      if (typeof value !== 'string' || !UUID.test(value)) return respond(400, { error: 'invalid_request' });
      requestId = value;
    } catch { return respond(400, { error: 'invalid_request' }); }

    let claimed = false;
    try {
      const user = await deps.authenticate(match[1]);
      if (!user) return respond(401, { error: 'unauthorized' });
      const claim = await deps.claim(requestId, user.id);
      if (claim.state === 'unavailable') return respond(404, { error: 'unavailable' });
      if (claim.state === 'busy') return respond(409, { error: 'alert_in_progress' });
      if (claim.state === 'exhausted') return respond(429, { error: 'alert_exhausted' });
      if (claim.state === 'no_owner_email') return respond(502, { error: 'alert_failed' });
      if (claim.state === 'done') return respond(200, { status: claim.status });
      if (claim.state !== 'send') return respond(500, { error: 'alert_unconfirmed' });
      claimed = true;

      const sentAt = deps.now();
      const content = alertEmail({
        ownerFirstName: claim.ownerFirstName, procheName: claim.procheName, requestedAt: claim.requestedAt,
        opensAt: new Date(sentAt.getTime() + 48 * 3600_000), timeZone: deps.timeZone,
      });
      try {
        await deps.send({ to: claim.ownerEmail, ...content, date: sentAt, messageId: `${deps.newId()}@${deps.senderDomain}` });
      } catch (error) {
        // SmtpError contient uniquement des messages définis dans le client SMTP et un code numérique.
        const diagnostic = error instanceof SmtpError
          ? `${error.message}${error.code === undefined ? '' : ` (code SMTP ${error.code})`}`
          : error instanceof Error ? error.name : 'Error';
        console.error('emergency-alert: envoi SMTP refusé ou interrompu', diagnostic);
        // L'échec est enregistré : le délai ne démarre pas et l'accès reste fermé.
        await deps.result(requestId, false).catch(() => {});
        return respond(502, { error: 'alert_failed' });
      }
      claimed = false;
      const saved = await deps.result(requestId, true);
      return respond(200, { status: saved.status, opensAt: saved.opensAt });
    } catch {
      // Si la confirmation n'a pas pu être enregistrée, la réservation expire et rien ne s'ouvre.
      if (claimed) await deps.result(requestId, false).catch(() => {});
      return respond(500, { error: 'alert_unconfirmed' });
    }
  };
}
