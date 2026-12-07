/**
 * Client SMTP minimal, sans dépendance, indépendant du runtime : la connexion est
 * fournie par l'Edge Function (Deno) ou par les tests (Node). Un envoi n'est
 * considéré comme confirmé que lorsque le serveur répond 250 après DATA.
 */
export type SmtpSocket = {
  read(buffer: Uint8Array): Promise<number | null>;
  write(data: Uint8Array): Promise<number>;
  close(): void;
};
export type SmtpSecurity = 'starttls' | 'tls' | 'none';
export type SmtpDialer = {
  connect(host: string, port: number, tls: boolean): Promise<SmtpSocket>;
  startTls(socket: SmtpSocket, host: string): Promise<SmtpSocket>;
};
export type SmtpSettings = {
  host: string;
  port: number;
  security: SmtpSecurity;
  username: string;
  password: string;
  sender: string;
  senderName: string;
  heloName: string;
};
export type MailMessage = { to: string; subject: string; text: string; messageId: string; date: Date };

export class SmtpError extends Error {
  readonly code?: number;
  constructor(message: string, code?: number) { super(message); this.name = 'SmtpError'; this.code = code; }
}

const ADDRESS = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'inbucket', 'mailpit', 'host.docker.internal']);
export const isLocalSmtpHost = (host: string) => LOCAL_HOSTS.has(host.toLowerCase());
export const validAddress = (value: string) => value.length <= 254 && ADDRESS.test(value);

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const base64 = (value: string) => {
  let binary = '';
  for (const byte of encoder.encode(value)) binary += String.fromCharCode(byte);
  return btoa(binary);
};
const encodedWord = (value: string) => /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${base64(value)}?=`;
const oneLine = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();

/** Message MIME texte en UTF-8, corps en base64 : aucune ligne ne peut commencer par un point. */
export function formatMessage(settings: Pick<SmtpSettings, 'sender' | 'senderName'>, message: MailMessage): string {
  const body = base64(message.text.replace(/\r?\n/g, '\r\n')).replace(/.{1,76}/g, '$&\r\n');
  const name = oneLine(settings.senderName).replace(/["\\]/g, '');
  return [
    `From: ${name ? `"${encodedWord(name)}" ` : ''}<${settings.sender}>`,
    `To: <${message.to}>`,
    `Subject: ${encodedWord(oneLine(message.subject))}`,
    `Date: ${message.date.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${message.messageId}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    'Auto-Submitted: auto-generated',
    '',
    body,
  ].join('\r\n');
}

class Replies {
  #buffer = '';
  readonly socket: SmtpSocket;
  constructor(socket: SmtpSocket) { this.socket = socket; }
  async next(): Promise<{ code: number; lines: string[] }> {
    const lines: string[] = [];
    for (;;) {
      const end = this.#buffer.indexOf('\r\n');
      if (end === -1) {
        if (this.#buffer.length > 16_384) throw new SmtpError('Réponse SMTP trop longue');
        const chunk = new Uint8Array(4096);
        const size = await this.socket.read(chunk);
        if (size === null) throw new SmtpError('Connexion SMTP fermée');
        this.#buffer += decoder.decode(chunk.subarray(0, size));
        continue;
      }
      const line = this.#buffer.slice(0, end);
      this.#buffer = this.#buffer.slice(end + 2);
      const match = /^(\d{3})([ -])(.*)$/.exec(line);
      if (!match) throw new SmtpError('Réponse SMTP illisible');
      lines.push(match[3]);
      if (match[2] === ' ') return { code: Number(match[1]), lines };
    }
  }
}

export async function sendMail(settings: SmtpSettings, dialer: SmtpDialer, message: MailMessage, timeoutMs = 30_000): Promise<void> {
  if (!validAddress(settings.sender) || !validAddress(message.to)) throw new SmtpError('Adresse e-mail invalide');
  if (settings.security === 'none' && !isLocalSmtpHost(settings.host)) throw new SmtpError('SMTP sans chiffrement réservé aux essais locaux');
  if (!/^[a-zA-Z0-9.-]{1,253}$/.test(settings.heloName)) throw new SmtpError('Nom EHLO invalide');
  let socket: SmtpSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => { socket?.close(); reject(new SmtpError('Délai SMTP dépassé')); }, timeoutMs);
  });
  const dialog = async () => {
    socket = await dialer.connect(settings.host, settings.port, settings.security === 'tls');
    let replies = new Replies(socket);
    const send = async (line: string) => { await writeAll(socket!, encoder.encode(`${line}\r\n`)); };
    const expect = async (codes: number[], step: string) => {
      const reply = await replies.next();
      if (!codes.includes(reply.code)) throw new SmtpError(`Refus SMTP à l'étape ${step}`, reply.code);
      return reply;
    };
    await expect([220], 'accueil');
    await send(`EHLO ${settings.heloName}`);
    let capabilities = (await expect([250], 'EHLO')).lines.map((line) => line.toUpperCase());
    if (settings.security === 'starttls') {
      if (!capabilities.includes('STARTTLS')) throw new SmtpError('Le serveur ne propose pas STARTTLS');
      await send('STARTTLS');
      await expect([220], 'STARTTLS');
      socket = await dialer.startTls(socket, settings.host);
      replies = new Replies(socket);
      await send(`EHLO ${settings.heloName}`);
      capabilities = (await expect([250], 'EHLO TLS')).lines.map((line) => line.toUpperCase());
    }
    if (settings.username) {
      const auth = capabilities.find((line) => line.startsWith('AUTH ') || line.startsWith('AUTH='))?.slice(5).split(/\s+/) ?? [];
      if (auth.includes('PLAIN')) {
        await send(`AUTH PLAIN ${base64(`\0${settings.username}\0${settings.password}`)}`);
        await expect([235], 'authentification');
      } else if (auth.includes('LOGIN')) {
        await send('AUTH LOGIN');
        await expect([334], 'authentification');
        await send(base64(settings.username));
        await expect([334], 'authentification');
        await send(base64(settings.password));
        await expect([235], 'authentification');
      } else throw new SmtpError('Aucune méthode d’authentification SMTP compatible');
    }
    await send(`MAIL FROM:<${settings.sender}>`);
    await expect([250], 'MAIL FROM');
    await send(`RCPT TO:<${message.to}>`);
    await expect([250, 251], 'RCPT TO');
    await send('DATA');
    await expect([354], 'DATA');
    await writeAll(socket, encoder.encode(`${formatMessage(settings, message)}\r\n.\r\n`));
    // Seule cette réponse confirme que le serveur a accepté le message.
    await expect([250], 'fin du message');
    try { await send('QUIT'); await replies.next(); } catch { /* Le message est déjà accepté. */ }
  };
  try {
    await Promise.race([dialog(), timeout]);
  } finally {
    clearTimeout(timer);
    try { (socket as SmtpSocket | null)?.close(); } catch { /* Déjà fermée. */ }
  }
}

async function writeAll(socket: SmtpSocket, data: Uint8Array) {
  let offset = 0;
  while (offset < data.length) {
    const written = await socket.write(data.subarray(offset));
    if (written <= 0) throw new SmtpError('Écriture SMTP impossible');
    offset += written;
  }
}
