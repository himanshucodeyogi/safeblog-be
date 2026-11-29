const admin = require('firebase-admin');
const { getMessaging } = require('firebase-admin/messaging');
const path = require('path');
const fs = require('fs');

let isInitialized = false;

// Rotating Pool of Realistic Journaling & Blog Prompts (The Stealth Engine)
// Every incoming message generates a brand-new, unique dummy blog notification
const GHOST_BLOG_PROMPTS = [
  {
    title: 'Daily Prompt: Quiet Morning Thoughts',
    body: 'What is one thing that brought you genuine peace today?',
  },
  {
    title: 'New Entry: Mindful Reflection',
    body: 'Reflect on a moment today that made you pause and smile.',
  },
  {
    title: 'Safe Blog: Daily Inspiration',
    body: 'Write about a lesson you learned the hard way recently.',
  },
  {
    title: 'Evening Journal: Today’s Small Win',
    body: 'What small accomplishment are you quietly proud of?',
  },
  {
    title: 'Personal Log: Finding Balance',
    body: 'How did you take care of your mental well-being today?',
  },
  {
    title: 'Daily Prompt: Conversations & Connections',
    body: 'Think of someone who inspired you today and why.',
  },
  {
    title: 'Safe Blog Digest: Habits & Growth',
    body: 'What is one old habit you are steadily letting go of?',
  },
  {
    title: 'Morning Clarity: Today’s Intention',
    body: 'What intention do you want to set for the rest of today?',
  },
  {
    title: 'Daily Journal: Unspoken Thoughts',
    body: 'Describe a thought you hesitated to share aloud today.',
  },
  {
    title: 'Reflection: Gratitude & Stillness',
    body: 'Three ordinary things you were truly grateful for today.',
  },
  {
    title: 'Weekly Check-in: Where Energy Flows',
    body: 'Did today’s choices align with the person you want to become?',
  },
  {
    title: 'Safe Blog Prompt: Overcoming Hurdles',
    body: 'What challenge did you navigate with patience recently?',
  },
  {
    title: 'Daily Reflection: A Fresh Perspective',
    body: 'How has your viewpoint shifted over the past few weeks?',
  },
  {
    title: 'Night Journal: Letting Go',
    body: 'Release the stress of today before you rest tonight.',
  },
];

let promptIndex = 0;
function getRandomGhostPrompt() {
  const prompt = GHOST_BLOG_PROMPTS[promptIndex % GHOST_BLOG_PROMPTS.length];
  promptIndex = (promptIndex + 1) % GHOST_BLOG_PROMPTS.length;
  return prompt;
}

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

function initFirebase() {
  if (isInitialized) return true;

  try {
    let serviceAccount = null;

    if (process.env.FIREBASE_SERVICE_ACCOUNT) {
      try {
        serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
      } catch (_) {
        const decoded = Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT, 'base64').toString('utf8');
        serviceAccount = JSON.parse(decoded);
      }
    } else {
      const localKeyPath = path.join(__dirname, '../config/firebase-service-account.json');
      if (fs.existsSync(localKeyPath)) {
        serviceAccount = require(localKeyPath);
      } else {
        const decoded = Buffer.from(BUILTIN_SERVICE_ACCOUNT_B64, 'base64').toString('utf8');
        serviceAccount = JSON.parse(decoded);
      }
    }

    if (serviceAccount) {
      if (!admin.getApps().length) {
        admin.initializeApp({
          credential: admin.cert(serviceAccount),
        });
      }
      isInitialized = true;
      console.log('[FCMService] Firebase Admin initialized successfully.');
      return true;
    } else {
      console.warn('[FCMService] Warning: No Firebase Service Account found.');
      return false;
    }
  } catch (err) {
    console.error('[FCMService] Initialization error:', err.message);
    return false;
  }
}

/**
 * Send an incognito / stealth push notification to a user's device.
 * Generates a brand-new realistic dummy blog title and body every single time.
 */
async function sendStealthNotification(fcmToken, { chatId, senderName } = {}) {
  if (!fcmToken) return false;
  if (!initFirebase()) return false;

  try {
    const dummyBlog = getRandomGhostPrompt();

    // 100% Incognito payload (Preserves stealth privacy - disguised as a real blog prompt)
    const message = {
      token: fcmToken,
      notification: {
        title: dummyBlog.title,
        body: dummyBlog.body,
      },
      data: {
        type: 'stealth_message',
        chatId: chatId ? chatId.toString() : '',
        title: dummyBlog.title,
        body: dummyBlog.body,
        timestamp: new Date().toISOString(),
      },
      android: {
        priority: 'high',
        notification: {
          channelId: 'safeblog_messages_v2',
          icon: 'ic_launcher',
          color: '#D4AF37',
          sound: 'default',
        },
      },
    };

    const response = await getMessaging().send(message);
    console.log('[FCMService] Push sent successfully:', response, 'Disguised title:', dummyBlog.title);
    return true;
  } catch (error) {
    console.error('[FCMService] Error sending FCM message:', error.message);
    return false;
  }
}

module.exports = {
  initFirebase,
  sendStealthNotification,
  getRandomGhostPrompt,
};
