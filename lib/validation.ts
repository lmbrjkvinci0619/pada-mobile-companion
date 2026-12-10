const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_INPUT_LENGTH = 10000;
const MAX_EMAIL_LENGTH = 255;

export function isValidEmail(email: string): boolean {
  if (!email || typeof email !== "string") return false;
  const trimmed = email.trim().toLowerCase();
  if (trimmed.length > MAX_EMAIL_LENGTH) return false;
  return EMAIL_REGEX.test(trimmed);
}

/**
 * TopScore accepts either an email address or a site username. Validate that
 * the value is a single, non-empty token rather than forcing an email shape,
 * which would lock out accounts that sign in with a username.
 */
export function isValidLoginIdentifier(value: string): boolean {
  if (!value || typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_EMAIL_LENGTH) return false;
  if (/\s/.test(trimmed)) return false;
  return isValidEmail(trimmed) || /^[^\s@]+$/.test(trimmed);
}

export function sanitizeString(input: unknown): string {
  if (typeof input !== "string") return "";
  return input
    .slice(0, MAX_INPUT_LENGTH)
    .replace(/[<>]/g, "")
    .trim();
}

const ALLOWED_ANNOUNCEMENT_TAGS = new Set(["b", "i", "u", "em", "strong", "br", "p"]);

/**
 * Strips everything that is not a plain formatting tag from announcement
 * content. Allowed tags are re-emitted without attributes, so event
 * handlers, styles, and URLs can never survive. Closing tags are preserved
 * — dropping them would produce malformed markup.
 */
export function sanitizeAnnouncementContent(content: unknown): string {
  if (typeof content !== "string") return "";
  return content
    .slice(0, MAX_INPUT_LENGTH)
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, "")
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, "")
    .replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g, (match, rawName: string) => {
      const name = rawName.toLowerCase();
      if (!ALLOWED_ANNOUNCEMENT_TAGS.has(name)) return "";
      return match.startsWith("</") ? `</${name}>` : `<${name}>`;
    })
    .replace(/javascript:/gi, "")
    .replace(/vbscript:/gi, "")
    .replace(/data:text\/html/gi, "")
    .trim();
}

/**
 * Plain-text rendering for announcement titles/content.
 *
 * The composer stores sanitized content that may contain a small allowlist of
 * formatting tags, but the app renders announcements with `<Text>`, which shows
 * tags literally. Convert to readable text so legacy rows and new rows look the
 * same.
 */
export function htmlToPlainText(input: unknown): string {
  if (typeof input !== "string") return "";
  return input
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const loginAttempts = new Map<string, RateLimitEntry>();
const MAX_TRACKED_IDENTIFIERS = 1000;
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_COOLDOWN_MS = 5 * 60 * 1000;
const LOGIN_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
let lastLoginCleanup = Date.now();

function cleanupExpiredLoginAttempts(): void {
  const now = Date.now();
  if (now - lastLoginCleanup < LOGIN_CLEANUP_INTERVAL_MS) return;
  lastLoginCleanup = now;
  let deleted = 0;
  for (const [key, entry] of loginAttempts.entries()) {
    if (now > entry.resetAt) {
      loginAttempts.delete(key);
      deleted++;
    }
    if (deleted > 100) break;
  }
  if (loginAttempts.size > MAX_TRACKED_IDENTIFIERS) {
    let removed = 0;
    for (const key of loginAttempts.keys()) {
      loginAttempts.delete(key);
      removed++;
      if (removed >= 100) break;
    }
  }
}

// Pure check — does not mutate state. Callers must call recordFailedLogin on failure.
export function checkLoginRateLimit(identifier: string): { allowed: boolean; retryAfterMs?: number } {
  cleanupExpiredLoginAttempts();
  const now = Date.now();
  const entry = loginAttempts.get(identifier);

  if (!entry || now > entry.resetAt) {
    return { allowed: true };
  }

  if (entry.count >= LOGIN_MAX_ATTEMPTS) {
    return { allowed: false, retryAfterMs: entry.resetAt + LOGIN_COOLDOWN_MS - now };
  }

  return { allowed: true };
}

export function recordFailedLogin(identifier: string): void {
  cleanupExpiredLoginAttempts();
  const now = Date.now();
  const entry = loginAttempts.get(identifier);

  if (entry && now < entry.resetAt) {
    entry.count += 1;
  } else {
    loginAttempts.set(identifier, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  }
}

export function clearLoginRateLimit(identifier: string): void {
  loginAttempts.delete(identifier);
}

export function getLoginAttemptsRemaining(identifier: string): number {
  cleanupExpiredLoginAttempts();
  const now = Date.now();
  const entry = loginAttempts.get(identifier);

  if (!entry || now > entry.resetAt) {
    return LOGIN_MAX_ATTEMPTS;
  }

  return Math.max(0, LOGIN_MAX_ATTEMPTS - entry.count);
}