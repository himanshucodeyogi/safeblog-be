const admin = require('firebase-admin');
const { getMessaging } = require('firebase-admin/messaging');
const path = require('path');
const fs = require('fs');

let isInitialized = false;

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
      console.warn('[FCMService] Warning: No Firebase Service Account found. FCM push notifications disabled until key is added.');
      return false;
    }
  } catch (err) {
    console.error('[FCMService] Initialization error:', err.message);
    return false;
  }
}

/**
 * Send an incognito / stealth push notification to a user's device
 */
async function sendStealthNotification(fcmToken, { chatId, senderName } = {}) {
  if (!fcmToken) return false;
  if (!initFirebase()) return false;

  try {
    // 100% Incognito payload (Preserves stealth privacy - no private chat details exposed to Google)
    const message = {
      token: fcmToken,
      notification: {
        title: 'Safe Blog Prompt',
        body: 'Daily Prompt: What are you grateful for today?',
      },
      data: {
        type: 'stealth_message',
        chatId: chatId ? chatId.toString() : '',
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
    console.log('[FCMService] Push sent successfully:', response);
    return true;
  } catch (error) {
    console.error('[FCMService] Error sending FCM message:', error.message);
    return false;
  }
}

module.exports = {
  initFirebase,
  sendStealthNotification,
};
