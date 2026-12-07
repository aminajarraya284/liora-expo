/** Traduit les erreurs Supabase Auth liées aux e-mails de code, sans dépendance réseau. */
export function emailCodeError(error: { code?: string; status?: number } | null | undefined, fallback: string): string {
  if (!error) return fallback;
  if (error.code === 'over_email_send_rate_limit' || error.code === 'over_request_rate_limit' || error.status === 429) {
    return 'Trop de demandes de code. Patientez quelques minutes avant de réessayer.';
  }
  if (error.code === 'email_not_confirmed') {
    return 'Adresse e-mail non confirmée. Reprenez « Créer un compte » avec la même adresse pour recevoir un nouveau code.';
  }
  if (error.code === 'otp_expired') return 'Le code est incorrect ou expiré. Demandez un nouveau code.';
  return fallback;
}
