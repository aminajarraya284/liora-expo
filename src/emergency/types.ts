export type EmergencyStatus = 'notifying' | 'alert_failed' | 'waiting' | 'active' | 'denied' | 'revoked' | 'expired';
/** Résultat de l'alerte e-mail envoyée au propriétaire par la fonction emergency-alert. */
export type EmergencyAlertResult = 'sent' | 'failed' | 'unconfirmed' | 'busy' | 'not_needed' | 'exhausted' | 'unavailable';

export type EmergencyKey = {
  id: string;
  procheId: string;
  procheName: string;
  recipientEmail: string;
  documentIds: string[];
  createdAt: string;
  revokedAt: string | null;
};

export type EmergencyRequest = {
  id: string;
  keyId: string;
  ownerName: string;
  procheName: string;
  reason: string;
  requestedAt: string;
  /** Null tant que l'alerte e-mail du propriétaire n'est pas confirmée : le délai n'a pas commencé. */
  opensAt: string | null;
  expiresAt: string | null;
  alertSentAt: string | null;
  status: EmergencyStatus;
  role: 'owner' | 'recipient';
};

export type EmergencyState = {
  keys: EmergencyKey[];
  requests: EmergencyRequest[];
  serverNow: string;
};

export type CreateEmergencyKey = {
  procheId: string;
  recipientEmail: string;
  documentIds: string[];
};

export type EmergencyDocument = {
  id: string;
  name: string;
  kind: string;
  size: number;
  date: string;
  path: string;
};

export type EmergencyDocuments = {
  ownerName: string;
  expiresAt: string;
  documents: EmergencyDocument[];
};

export const EMERGENCY_STATUS_LABEL: Record<EmergencyStatus, string> = {
  notifying: 'Alerte e-mail en cours d’envoi',
  alert_failed: 'Alerte e-mail non envoyée',
  waiting: 'En attente — délai de 48 h',
  active: 'Accès ouvert',
  denied: 'Demande refusée',
  revoked: 'Clé révoquée',
  expired: 'Accès expiré',
};
