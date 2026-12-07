import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { emailCodeError } from '../src/services/email-code-errors';
import { isOtpCode, OTP_RESEND_SECONDS } from '../src/utils/validation';

/** Codes e-mail : format accepté et messages d'erreur, sans appel réseau. */
describe('codes e-mail', () => {
  test('format du code', () => {
    assert.equal(isOtpCode('123456'), true);
    assert.equal(isOtpCode(' 123456 '), true);
    assert.equal(isOtpCode('1234567890'), true);
    assert.equal(isOtpCode('12345'), false);
    assert.equal(isOtpCode('12345678901'), false);
    assert.equal(isOtpCode('12a456'), false);
    assert.equal(isOtpCode(''), false);
  });

  test('délai de renvoi aligné sur config.toml', async () => {
    const { readFile } = await import('node:fs/promises');
    const config = await readFile(new URL('../supabase/config.toml', import.meta.url), 'utf8');
    const email = config.slice(config.indexOf('[auth.email]'));
    assert.match(email, new RegExp(`max_frequency = "${OTP_RESEND_SECONDS}s"`));
    assert.match(email, /otp_length = 6\b/);
    assert.match(email, /otp_expiry = 900\b/);
  });

  test('messages d’erreur', () => {
    const fallback = 'repli';
    assert.equal(emailCodeError(null, fallback), fallback);
    assert.equal(emailCodeError({ code: 'unexpected_failure', status: 500 }, fallback), fallback);
    assert.match(emailCodeError({ code: 'over_email_send_rate_limit', status: 429 }, fallback), /Patientez/);
    assert.match(emailCodeError({ status: 429 }, fallback), /Patientez/);
    assert.match(emailCodeError({ code: 'email_not_confirmed', status: 400 }, fallback), /non confirmée/);
    assert.match(emailCodeError({ code: 'otp_expired', status: 403 }, fallback), /expiré/);
  });
});
