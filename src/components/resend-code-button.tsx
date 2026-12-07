import React, { useEffect, useState } from 'react';
import type { Result } from '../state/types';
import { C } from '../theme';
import { OTP_RESEND_SECONDS } from '../utils/validation';
import { OutlineBtn } from './controls';
import { T } from './text';

/**
 * Bouton « Renvoyer le code » avec un délai d'attente.
 * Le délai suit auth.email.max_frequency : Supabase refuserait un envoi plus rapproché.
 */
export function ResendCodeButton({ onResend, disabled }: { onResend: () => Promise<Result>; disabled?: boolean }) {
  const [wait, setWait] = useState(OTP_RESEND_SECONDS);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait((s) => s - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const resend = async () => {
    if (busy || wait > 0) return;
    setBusy(true);
    setNote(null);
    try {
      const result = await onResend();
      setNote(result.ok ? { ok: true, text: result.message ?? 'Un nouveau code vient d’être envoyé.' } : { ok: false, text: result.error });
      setWait(OTP_RESEND_SECONDS);
    } catch {
      setNote({ ok: false, text: 'Le code n’a pas pu être renvoyé. Réessayez plus tard.' });
    } finally { setBusy(false); }
  };

  return (
    <>
      <OutlineBtn small icon="refresh-outline" label={wait > 0 ? `Renvoyer le code (${wait} s)` : 'Renvoyer le code'} onPress={resend} disabled={disabled || busy || wait > 0} style={{ marginTop: 10 }} />
      {!!note && <T v="small" c={note.ok ? undefined : C.danger} style={{ marginTop: 6 }} accessibilityLiveRegion="polite">{note.text}</T>}
    </>
  );
}
