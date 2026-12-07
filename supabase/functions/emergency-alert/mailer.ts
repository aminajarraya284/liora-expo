import nodemailer from 'nodemailer';
import type { AlertMessage } from './handler.ts';

export type SmtpSettings = {
  host: string;
  port: number;
  tls: 'implicit' | 'starttls' | 'none';
  user: string;
  pass: string;
  from: string;
};

// Le texte clair n'est accepté que vers le Mailpit de la pile Supabase locale.
const LOCAL_HOSTS = /^(?:localhost|127\.0\.0\.1|inbucket|host\.docker\.internal)$/;

/** Lit les secrets de l'Edge Function. Toute valeur manquante bloque l'envoi, donc l'ouverture. */
export function smtpSettings(env: (name: string) => string | undefined): SmtpSettings | null {
  const host = (env('LIORA_ALERT_SMTP_HOST') ?? '').trim();
  const port = Number(env('LIORA_ALERT_SMTP_PORT') ?? '465');
  const tls = (env('LIORA_ALERT_SMTP_TLS') ?? 'implicit').trim();
  const user = env('LIORA_ALERT_SMTP_USER') ?? '';
  const pass = env('LIORA_ALERT_SMTP_PASS') ?? '';
  const from = (env('LIORA_ALERT_SMTP_FROM') ?? '').trim();
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !from) return null;
  if (tls !== 'implicit' && tls !== 'starttls' && tls !== 'none') return null;
  if (tls === 'none' && !LOCAL_HOSTS.test(host)) return null;
  return { host, port, tls, user, pass, from };
}

export function createSmtpSender(settings: SmtpSettings | null) {
  const transport = settings && nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.tls === 'implicit',
    requireTLS: settings.tls === 'starttls',
    ignoreTLS: settings.tls === 'none',
    auth: settings.user ? { user: settings.user, pass: settings.pass } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  return async (message: AlertMessage): Promise<void> => {
    if (!settings || !transport) throw new Error('SMTP not configured');
    const info = await transport.sendMail({ from: settings.from, to: message.to, subject: message.subject, text: message.text });
    const accepted = (info.accepted ?? []).map((address) => String(address).toLowerCase());
    // Confirmation : le serveur SMTP a accepté ce destinataire précis, sans aucun refus.
    if (!accepted.includes(message.to.toLowerCase()) || (info.rejected ?? []).length) throw new Error('SMTP rejected');
  };
}
