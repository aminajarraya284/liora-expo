import { createClient } from '@supabase/supabase-js';
import { type AlertClaim, createEmergencyAlertHandler } from './handler.ts';
import { createSmtpSender, smtpSettings } from './mailer.ts';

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

// Le secret administratif et l'identifiant SMTP restent exclusivement dans l'environnement de la fonction.
const userClient = createClient(url, publishable, options);
const admin = createClient(url, secret, options);
const send = createSmtpSender(smtpSettings((name) => Deno.env.get(name)));

Deno.serve(createEmergencyAlertHandler({
  async authenticate(jwt) {
    const { data, error } = await userClient.auth.getUser(jwt);
    return error || !data.user ? null : { id: data.user.id };
  },
  async claim(requestId, recipientId) {
    const { data, error } = await admin.rpc('liora_emergency_alert_claim', { p_request_id: requestId, p_recipient_id: recipientId });
    if (error) throw error;
    return data as AlertClaim;
  },
  send,
  async result(requestId, claim, sent) {
    const { data, error } = await admin.rpc('liora_emergency_alert_result', { p_request_id: requestId, p_claim: claim, p_sent: sent });
    if (error) throw error;
    return data as { state: string };
  },
}));
