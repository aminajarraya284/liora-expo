type Identity = { id: string };
export type AlertClaim =
  | { state: 'claimed'; claim: string; ownerEmail: string; ownerFirstName: string; procheName: string; requestedAt: string }
  | { state: 'sent' | 'not_needed' | 'busy' | 'exhausted' | 'no_owner_email' | 'unavailable' };
export type AlertMessage = { to: string; subject: string; text: string };

/** Les accès administrateur et SMTP ne sont créés que par l'Edge Function, jamais dans l'app. */
export type EmergencyAlertDependencies = {
  authenticate(jwt: string): Promise<Identity | null>;
  claim(requestId: string, recipientId: string): Promise<AlertClaim>;
  /** Résout uniquement quand le serveur SMTP a accepté le message pour le destinataire. */
  send(message: AlertMessage): Promise<void>;
  result(requestId: string, claim: string, sent: boolean): Promise<{ state: string }>;
  now?(): Date;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-upsert',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const respond = (status: number, body: unknown) => Response.json(body, {
  status,
  headers: { ...CORS, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});
// Retire les retours à la ligne et caractères de contrôle d'un nom saisi par un utilisateur.
const clean = (value: string, max: number) => value.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export function alertMessage(claim: Extract<AlertClaim, { state: 'claimed' }>, now: Date): AlertMessage {
  const proche = clean(claim.procheName, 120) || 'Votre proche';
  const firstName = clean(claim.ownerFirstName, 80);
  // L'ouverture réelle est fixée après l'acceptation du message : elle ne peut pas être plus tôt.
  const opens = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Europe/Paris' })
    .format(new Date(now.getTime() + 48 * 3600_000));
  return {
    to: claim.ownerEmail,
    subject: 'LIORA : une demande d’accès d’urgence attend votre réponse',
    text: [
      firstName ? `Bonjour ${firstName},` : 'Bonjour,',
      '',
      `${proche} a demandé l’accès d’urgence aux documents que vous lui avez confiés avec la Clé 48 h.`,
      '',
      `Sans refus de votre part dans Liora, l’accès s’ouvrira automatiquement au plus tôt le ${opens} (heure de Paris), pour 24 heures.`,
      '',
      'Ouvrez Liora, rubrique Clé d’urgence, pour lire le motif, autoriser ou refuser la demande.',
      'Si vous ne reconnaissez pas cette demande, refusez-la puis révoquez la clé.',
      '',
      'Ce message ne contient aucun document. LIORA ne vous demandera jamais votre mot de passe par e-mail.',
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
    if (Number(request.headers.get('content-length') ?? 0) > 512) return respond(413, { error: 'invalid_request' });

    try {
      const user = await deps.authenticate(match[1]);
      if (!user) return respond(401, { error: 'unauthorized' });
      const raw = await request.text();
      if (raw.length > 512) return respond(413, { error: 'invalid_request' });
      let body: unknown;
      try { body = JSON.parse(raw); } catch { return respond(400, { error: 'invalid_request' }); }
      const requestId = (body as { requestId?: unknown } | null)?.requestId;
      if (!body || typeof body !== 'object' || Array.isArray(body) || typeof requestId !== 'string' || !UUID.test(requestId)
        || Object.keys(body).some((key) => key !== 'requestId')) return respond(400, { error: 'invalid_request' });

      // Le destinataire est celui du JWT : un identifiant envoyé par le client n'est jamais utilisé.
      const claim = await deps.claim(requestId, user.id);
      if (claim.state !== 'claimed') return respond(200, { alert: claim.state === 'no_owner_email' ? 'failed' : claim.state });

      let sent = false;
      try {
        await deps.send(alertMessage(claim, deps.now?.() ?? new Date()));
        sent = true;
      } catch { /* Aucune adresse, aucun contenu ni détail SMTP n'est journalisé. */ }
      // Sans acceptation SMTP, le délai ne démarre pas et l'accès reste fermé.
      const recorded = await deps.result(requestId, claim.claim, sent);
      if (sent && recorded.state === 'sent') return respond(200, { alert: 'sent' });
      return respond(200, { alert: sent ? 'unconfirmed' : 'failed' });
    } catch {
      return respond(503, { error: 'alert_unavailable' });
    }
  };
}
