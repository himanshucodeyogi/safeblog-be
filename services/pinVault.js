const crypto = require('node:crypto');

const DEV_FALLBACK_SECRET = 'safeblog_super_secret_jwt_key_development_only';

function isDeployedRuntime() {
  try {
    if (
      typeof navigator !== 'undefined' &&
      /Cloudflare-Workers/i.test(String(navigator.userAgent || ''))
    ) {
      return true;
    }
  } catch (_) {}
  return (
    process.env.NODE_ENV === 'production' ||
    process.env.VERCEL === '1' ||
    process.env.VERCEL_ENV === 'production' ||
    process.env.CF_PAGES === '1'
  );
}

/**
 * Candidate secrets in priority order:
 *   1. CONSOLE_PIN_KEY — the dedicated vault key (intended setting).
 *   2. JWT_SECRET — legacy fallback so PINs encrypted before CONSOLE_PIN_KEY
 *      was configured stay readable during rotation.
 *   3. Public dev fallback — local development only, never in a deployed runtime.
 */
function getCandidateSecrets() {
  const secrets = [];
  const dedicated = (process.env.CONSOLE_PIN_KEY || '').trim();
  if (dedicated) secrets.push(dedicated);
  const jwt = (process.env.JWT_SECRET || '').trim();
  if (jwt && !secrets.includes(jwt)) secrets.push(jwt);
  if (!isDeployedRuntime() && !secrets.includes(DEV_FALLBACK_SECRET)) {
    secrets.push(DEV_FALLBACK_SECRET);
  }
  return secrets;
}

function deriveKey(secret) {
  return crypto.createHash('sha256').update(secret, 'utf8').digest();
}

let warnedAboutFallback = false;

function getVaultKey() {
  const candidates = getCandidateSecrets();
  if (candidates.length === 0) {
    throw new Error(
      '[pinVault] CONSOLE_PIN_KEY (or JWT_SECRET) must be set in a deployed runtime ' +
        '— refusing to store PINs under the public development fallback.'
    );
  }

  const dedicated = (process.env.CONSOLE_PIN_KEY || '').trim();
  if (!dedicated && isDeployedRuntime() && !warnedAboutFallback) {
    warnedAboutFallback = true;
    console.warn(
      '[pinVault] CONSOLE_PIN_KEY is not set — PINs are stored encrypted under the ' +
        'JWT_SECRET fallback. Configure a dedicated CONSOLE_PIN_KEY; existing PINs ' +
        'remain decryptable while rotating.'
    );
  }

  return deriveKey(candidates[0]);
}

function encryptPin(plainPin) {
  if (plainPin === undefined || plainPin === null) return null;
  const pin = String(plainPin).trim();
  if (!pin) return null;

  const key = getVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(pin, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

function decryptPin(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;

  const iv = Buffer.from(parts[1], 'base64url');
  const tag = Buffer.from(parts[2], 'base64url');
  const data = Buffer.from(parts[3], 'base64url');

  // Try every configured key so entries encrypted with the JWT_SECRET fallback
  // (or the dev key) still open after CONSOLE_PIN_KEY is introduced.
  for (const secret of getCandidateSecrets()) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(secret), iv);
      decipher.setAuthTag(tag);
      const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
      return decrypted.toString('utf8');
    } catch (_) {
      // try next candidate
    }
  }
  return null;
}

module.exports = {
  encryptPin,
  decryptPin,
};
