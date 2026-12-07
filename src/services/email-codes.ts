import { cloudClient, cloudConfigurationError } from '../cloud/client';
import type { Result } from '../state/types';
import { isEmail } from '../utils/validation';
import { emailCodeError } from './email-code-errors';

/** Renvoie le code de confirmation d'inscription (modèle Supabase « confirmation », {{ .Token }}). */
export async function resendSignupCode(email: string): Promise<Result> {
  if (!isEmail(email)) return { ok: false, error: 'Veuillez saisir une adresse e-mail valide.' };
  if (!cloudClient) return { ok: false, error: cloudConfigurationError ?? 'Le mode en ligne n’est pas encore configuré.' };
  try {
    const { error } = await cloudClient.auth.resend({ type: 'signup', email: email.trim().toLowerCase() });
    if (error) return { ok: false, error: emailCodeError(error, 'Le code n’a pas pu être renvoyé. Réessayez plus tard.') };
    return { ok: true, message: 'Un nouveau code vient d’être envoyé. Seul le dernier code reçu est valable.' };
  } catch {
    return { ok: false, error: 'Connexion impossible. Vérifiez votre accès à Internet puis réessayez.' };
  }
}
