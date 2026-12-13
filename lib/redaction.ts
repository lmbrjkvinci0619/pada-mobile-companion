export const REDACTED = "[redacted]";

const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const BEARER_PATTERN = /\b(bearer\s+)[A-Za-z0-9._~+/-]+=*/gi;
const SECRET_PARAM_PATTERN =
  /\b(token|access_token|refresh_token|id_token|password|secret|api_key|sig|signature)=([^&\s"'#]+)/gi;

/**
 * Removes credentials and personal identifiers from free-form diagnostic text.
 *
 * TopScore and Supabase echo request details back in error messages, and error
 * stacks can embed URLs with secret query values. This keeps that text usable
 * for debugging without carrying emails, bearer tokens, or secret parameters
 * into telemetry or the on-device crash journal.
 */
export function redactSensitiveText(text: string): string {
  return text
    .replace(EMAIL_PATTERN, REDACTED)
    .replace(BEARER_PATTERN, `$1${REDACTED}`)
    .replace(SECRET_PARAM_PATTERN, `$1=${REDACTED}`);
}
