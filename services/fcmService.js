// firebase-admin / node:path / node:fs are NOT imported at module load:
// they do not run on Cloudflare Workers and a top-level require would break
// the whole bundle. They are required lazily only on the Node path.
const { BUILTIN_SERVICE_ACCOUNT_B64, loadServiceAccount } = require('./firebase-account');

let isInitialized = false;
let admin = null;
let getMessaging = null;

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



/** True when running inside the Cloudflare Workers runtime. */
function isWorkersRuntime() {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.userAgent === 'string' &&
    navigator.userAgent === 'Cloudflare-Workers'
  );
}

function initFirebase() {
  if (isInitialized) return true;

  // Workers: no firebase-admin available — the HTTP path in
  // sendStealthNotification handles it (and needs no init).
  if (isWorkersRuntime()) {
    isInitialized = true;
    return true;
  }

  try {
    let serviceAccount = loadServiceAccount();

    if (serviceAccount) {
      // Local dev convenience: prefer config/firebase-service-account.json
      // when present (Node-only environments).
      if (!process.env.FIREBASE_SERVICE_ACCOUNT) {
        try {
          const localKeyPath = require('path').join(__dirname, '../config/firebase-service-account.json');
          if (require('fs').existsSync(localKeyPath)) {
            serviceAccount = require(localKeyPath);
          }
        } catch (_) {}
      }

      if (!admin) {
        admin = require('firebase-admin');
        getMessaging = require('firebase-admin/messaging').getMessaging;
      }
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

  try {
    if (isWorkersRuntime()) {
      // Cloudflare Workers: FCM v1 REST with a WebCrypto-signed service JWT.
      const { sendMessage } = require('./fcm-http');
      let serviceAccount = loadServiceAccount();
      if (!serviceAccount) return false;
      const response = await sendMessage(serviceAccount, message);
      console.log('[FCMService] Push sent (workers-http):', response?.name, 'Disguised title:', dummyBlog.title);
      return true;
    }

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
