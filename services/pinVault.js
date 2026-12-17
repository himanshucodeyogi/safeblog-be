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

function getVaultKey() {
  // Dedicated key first. CONSOLE_PIN_KEY is the intended setting; JWT_SECRET is
  // kept as a fallback so PINs encrypted before it was configured stay
  // readable (changing the key makes old vault entries undecryptable).
  const dedicated = (process.env.CONSOLE_PIN_KEY || '').trim();
  const secret =
    dedicated ||
    (process.env.JWT_SECRET || '').trim() ||
    (isDeployedRuntime() ? null : DEV_FALLBACK_SECRET);

  if (!secret) {
    throw new Error(
      '[pinVault] CONSOLE_PIN_KEY (or JWT_SECRET) must be set in a deployed runtime ' +
        '— refusing to store PINs under the public development fallback.'
    );
  }
  return crypto.createHash('sha256').update(secret, 'utf8').digest();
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

  try {
    const key = getVaultKey();
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const data = Buffer.from(parts[3], 'base64url');

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (_) {
    return null;
  }
}

module.exports = {
  encryptPin,
  decryptPin,
};
