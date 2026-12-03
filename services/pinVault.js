const crypto = require('node:crypto');

function getVaultKey() {
  const secret =
    (process.env.CONSOLE_PIN_KEY && process.env.CONSOLE_PIN_KEY.trim()) ||
    (process.env.JWT_SECRET && process.env.JWT_SECRET.trim()) ||
    'safeblog_super_secret_jwt_key_development_only';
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
