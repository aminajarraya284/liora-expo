import { createClient } from '@supabase/supabase-js';
import { createEmergencyAlertHandler, type ClaimResult } from './handler.ts';
import { isLocalSmtpHost, sendMail, type SmtpDialer, type SmtpSecurity, type SmtpSettings, type SmtpSocket } from './smtp.ts';

const url = Deno.env.get('SUPABASE_URL') ?? '';
function defaultKey(name: string, legacy: string): string {
  try {
    const keys = JSON.parse(Deno.env.get(name) ?? '{}') as Record<string, unknown>;
    if (typeof keys.default === 'string' && keys.default) return keys.default;
  } catch { /* Ancien environnement Supabase : utiliser la clé injectée historique. */ }
  return Deno.env.get(legacy) ?? '';
}
const publishable = defaultKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY');
const secret = defaultKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY');
const options = {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: { fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, signal: AbortSignal.timeout(10_000) }) },
};
const userClient = createClient(url, publishable, options);
const admin = createClient(url, secret, options);

// Identifiants SMTP : secrets de l'Edge Function uniquement (jamais dans l'app ni dans le dépôt).
// Supabase hébergé bloque les ports sortants 25 et 587 : utilisez 2525 (STARTTLS) ou 465.
const env = (name: string) => (Deno.env.get(name) ?? '').trim();
const host = env('LIORA_ALERT_SMTP_HOST');
const security = (env('LIORA_ALERT_SMTP_SECURITY') || 'starttls') as SmtpSecurity;
const sender = env('LIORA_ALERT_SMTP_SENDER');
const settings: SmtpSettings = {
  host,
  port: Number(env('LIORA_ALERT_SMTP_PORT') || (security === 'tls' ? 465 : 2525)),
  security,
  username: env('LIORA_ALERT_SMTP_USER'),
  password: Deno.env.get('LIORA_ALERT_SMTP_PASS') ?? '',
  sender,
  senderName: env('LIORA_ALERT_SMTP_SENDER_NAME') || 'LIORA',
  heloName: env('LIORA_ALERT_SMTP_HELO') || sender.split('@')[1] || 'localhost',
};
const configured = !!host && !!sender && ['starttls', 'tls', 'none'].includes(security)
  && Number.isInteger(settings.port) && settings.port > 0 && settings.port < 65536
  && (security !== 'none' || isLocalSmtpHost(host));
if (!configured) console.error('emergency-alert: SMTP incomplet, aucune alerte ne sera envoyée et aucun délai ne démarrera');

const dialer: SmtpDialer = {
  async connect(hostname, port, tls) {
    return tls ? await Deno.connectTls({ hostname, port }) : await Deno.connect({ hostname, port });
  },
  async startTls(socket: SmtpSocket, hostname) {
    return await Deno.startTls(socket as Deno.TcpConn, { hostname });
  },
};

const handler = createEmergencyAlertHandler({
  async authenticate(jwt) {
    const { data, error } = await userClient.auth.getUser(jwt);
    return error || !data.user ? null : { id: data.user.id };
  },
  async claim(requestId, recipientId) {
    const { data, error } = await admin.rpc('liora_emergency_alert_claim', { p_request_id: requestId, p_recipient_id: recipientId });
    if (error) throw error;
    return data as ClaimResult;
  },
  async result(requestId, sent) {
    const { data, error } = await admin.rpc('liora_emergency_alert_result', { p_request_id: requestId, p_sent: sent });
    if (error) throw error;
    return data as { status: string; opensAt: string | null };
  },
  async send(message) {
    if (!configured) throw new Error('SMTP_NOT_CONFIGURED');
    await sendMail(settings, dialer, message);
  },
  now: () => new Date(),
  newId: () => crypto.randomUUID(),
  timeZone: env('LIORA_ALERT_TIMEZONE') || 'Europe/Paris',
  senderDomain: sender.split('@')[1] || 'liora.invalid',
});

Deno.serve(handler);
