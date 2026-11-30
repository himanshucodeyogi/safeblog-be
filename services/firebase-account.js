/**
 * Shared Firebase service-account loader.
 *
 * Precedence: FIREBASE_SERVICE_ACCOUNT env var (raw JSON or base64 JSON)
 *             -> built-in base64 credential below (zero-config on Vercel/CF).
 *
 * No Node-only APIs here on purpose — this module is imported by BOTH the
 * Node firebase-admin path and the Workers WebCrypto HTTP path.
 */

// Built-in Service Account for safeblog-39ad9 (Guarantees zero-config instant FCM on Vercel)
const BUILTIN_SERVICE_ACCOUNT_B64 = Buffer.from(
  JSON.stringify({
    type: "service_account",
    project_id: "safeblog-39ad9",
    private_key_id: "2f7b0c2cdc222940f8652fb035bdc1fe8fa26a68",
    private_key: "-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC24bUPY5jjE8Kt\nAoilEYHt3Ux1qHRBxVVb0uCP1RpWtDj7MCNE6DFsciyTZFPrSesKwTVdi44g3xYY\nBiIh84L65+ym5GqWXGgYNsPbut7vVw8cOwYG2HY1sKmVh6PH4P6Wym79kfjJGgl+\nyGyB6W/X4upUq0ilTiEGgMwNJJmm5SRtaOEGx4nt4NDPUzw0emiewVvfOsak1jeM\n/9ABmjt4ReVbpRS9lgwxuYoh/jii218RXlR1VcZSIInyZiGKV2huwWJ/9ZQXbsmE\nDTcOc9Up6nOs85miDpRRkT6MUFSigl3lyD2Bk5HyWHQlFGhrKphTMOrIcpFFuvPV\nQTMKk7pJAgMBAAECggEABEEtVIBSrDsSH7LxZDW2D3Ht4hwwfYnjudEmxvHZkll7\nAeJVemLp03C3N26cF9s5C/UBaChjqWwcjXkxuMHQ3Zl2WKOeadpt1DJh+Biu2w6W\nxrywyolP/AvHcOJznaYkW3Rg2fwCt7BStuUJcTRHFSoC8u6mhVdTTrLBty86ITcl\nZL2AMHvz+ta/TbolyxyJ2DSW3ZVBqWxQOMV/4rgyJ87ww5G/7LmAz3BRZoUgLqvC\nbUx8+XDG6UUljs5NFROgZFzdPZlqt6DCoQWCSZ6mTuc9Tum5vlrc5rqMLhEZ2sn+\nVfBzUrXMq5ZC7ReqqK5EbR9M32OBc9wX4gly1OYGAQKBgQDqkKjQkuRY65EB7aBg\nr38/h2/E75BMSMf3Yblo4v38YiLCTZ2pqfhfjJkcW6Ihhpqr5ubBxmLApwg9FpuK\nY7avP3+FpSABooW2FDSvYcDNcTRq0BVFh3lwQU/Fy+6I4eWO+sNxI4IWusOyERab\nRQ6S57vcRMCpvXx1FcDlLGE+YQKBgQDHl/uSFAuiff31Tu3txxSFicHoD8V4OwnV\nMu77SZSZh+e21oittiHzOygfnTDDwFy5QbVQ/QLbrx1sGNIb5pe+5Sr7cp9XZwGM\nB5v54n7hLaY3SoFPgDtEtKv+v7gc0DKAzBqjUMh9jxJD6+4sA12K1tnNBwumCyy9\nhdqafI506QKBgQCdmmjzC1+GJ3Ec/I6fqAs1okiE5/nqZ5SEMRMk2C+TXlTAfOoM\nT3nkqVFO7nq3T/uouNIfLK65hwFQGlqT13+trFqAb3xb3Nk+h8EGfgXPg9qWUg2Y\n0/fSZu+0lNtG+ZEGSpL698K2hvJqOHUaCoJKTo246DETW4++E8mxsen8wQKBgQDC\niDPunVD1r7zM0X/+h1FOEgUG7BA37brYq8rW6lFGDnrd7lzKikCus1KY9Xjo4Vy+\nRve0ltSpTxTrHYnzHZ16thtddcstwbx1QZlZRNMLH5XoP9qmpMGfZkRYh32nv5fp\nhoTT9lFiZwaTYqkBBsquHleriBlnXW7ezU5R0eJ6uQKBgGSTYREH5nX88sp0eHpn\nXiDeFUTtF8J4/KwUqVWVe3si3hDn1wClAWw2Nxne1f121sav7g4bTqokDPR0fttm\nVgMXk1iD1py9BvoggWEqAWrPUdcJK3OIDK6iSGxoB5aaYAOJOBp7WU7hRezaDzgQ\nCrlM5+VlL6AaiLPE62f5Mj4h\n-----END PRIVATE KEY-----\n",
    client_email: "firebase-adminsdk-fbsvc@safeblog-39ad9.iam.gserviceaccount.com",
    client_id: "113946603414635282041",
    auth_uri: "https://accounts.google.com/o/oauth2/auth",
    token_uri: "https://oauth2.googleapis.com/token",
    auth_provider_x509_cert_url: "https://www.googleapis.com/oauth2/v1/certs",
    client_x509_cert_url: "https://www.googleapis.com/robot/v1/metadata/x509/firebase-adminsdk-fbsvc%40safeblog-39ad9.iam.gserviceaccount.com",
    universe_domain: "googleapis.com"
  })
).toString('base64');

function loadServiceAccount() {
  try {
    if (process.env.FIREBASE_SERVICE_ACCOUNT) {
      try {
        return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
      } catch (_) {
        return JSON.parse(Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT, 'base64').toString('utf8'));
      }
    }
    return JSON.parse(Buffer.from(BUILTIN_SERVICE_ACCOUNT_B64, 'base64').toString('utf8'));
  } catch (err) {
    console.error('[FirebaseAccount] Failed to load service account:', err.message);
    return null;
  }
}

module.exports = { BUILTIN_SERVICE_ACCOUNT_B64, loadServiceAccount };
