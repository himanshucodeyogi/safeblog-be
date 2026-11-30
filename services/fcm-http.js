/**
 * FCM v1 HTTP sender — Cloudflare Workers compatible.
 *
 * firebase-admin does not run on Workers (it needs Node TLS/net internals),
 * so push notifications are sent through Google's public REST endpoints:
 *   1. Mint a service-account JWT and exchange it for an OAuth2 access token
 *      (RS256 signing via WebCrypto — available on Workers and Node >= 15).
 *   2. POST the message to https://fcm.googleapis.com/v1/projects/<id>/messages:send
 *
 * The access token is cached in memory until shortly before expiry, so the
 * RSA sign + token exchange happens at most once per ~hour per isolate.
 */

const { loadServiceAccount } = require('./firebase-account');

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

// ---- in-memory token cache (one entry per isolate) ----
let cachedToken = null; // { value, expiresAtMs }

function base64UrlEncode(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlEncodeText(text) {
  return base64UrlEncode(new TextEncoder().encode(text));
}

function pemToArrayBuffer(pem) {
  const normalized = pem
    .replace(/\\n/g, '\n')
    .replace('-----BEGIN PRIVATE KEY-----', '')
    .replace('-----END PRIVATE KEY-----', '')
    .replace(/\s+/g, '');
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function importPrivateKey(pem) {
  return crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(pem),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

async function getAccessToken(serviceAccount) {
  const nowMs = Date.now();
  if (cachedToken && cachedToken.expiresAtMs - 60000 > nowMs) {
    return cachedToken.value;
  }

  const issuedAt = Math.floor(nowMs / 1000);
  const header = base64UrlEncodeText(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64UrlEncodeText(
    JSON.stringify({
      iss: serviceAccount.client_email,
      scope: FCM_SCOPE,
      aud: GOOGLE_TOKEN_URL,
      iat: issuedAt,
      exp: issuedAt + 3600,
    })
  );
  const unsigned = `${header}.${claims}`;

  const key = await importPrivateKey(serviceAccount.private_key);
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(unsigned)
  );
  const jwt = `${unsigned}.${base64UrlEncode(signature)}`;

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Google token exchange failed: ${res.status} ${detail.slice(0, 200)}`);
  }

  const tokenData = await res.json();
  cachedToken = {
    value: tokenData.access_token,
    expiresAtMs: nowMs + (tokenData.expires_in || 3600) * 1000,
  };
  return cachedToken.value;
}

/**
 * Send one FCM message via the v1 REST API.
 * payload matches the shape firebase-admin's getMessaging().send() expects.
 */
async function sendMessage(serviceAccount, message) {
  const accessToken = await getAccessToken(serviceAccount);
  const url = `https://fcm.googleapis.com/v1/projects/${serviceAccount.project_id}/messages:send`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ message }),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`FCM send failed: ${res.status} ${detail.slice(0, 300)}`);
  }

  return res.json();
}

module.exports = { sendMessage, getAccessToken };