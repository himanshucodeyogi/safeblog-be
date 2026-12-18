// firebase-admin / node:path / node:fs are NOT imported at module load:
// they do not run on Cloudflare Workers and a top-level require would break
// the whole bundle. They are required lazily only on the Node path.
const { BUILTIN_SERVICE_ACCOUNT_B64, loadServiceAccount } = require('./firebase-account');

let isInitialized = false;
let admin = null;
let getMessaging = null;

// Rotating Pool of Realistic Journaling & Blog Prompts (The Stealth Engine)
// Every incoming message generates a brand-new, unique dummy blog notification.
// Spans every mood: life-meaningful, funny, business & motivation.
const GHOST_BLOG_PROMPTS = [
  // — Life & meaning —
  { title: 'Daily Prompt: Quiet Morning Thoughts', body: 'What is one thing that brought you genuine peace today?' },
  { title: 'New Entry: Mindful Reflection', body: 'Reflect on a moment today that made you pause and smile.' },
  { title: 'Safe Blog: Daily Inspiration', body: 'Write about a lesson you learned the hard way recently.' },
  { title: 'Evening Journal: Today’s Small Win', body: 'What small accomplishment are you quietly proud of?' },
  { title: 'Personal Log: Finding Balance', body: 'How did you take care of your mental well-being today?' },
  { title: 'Daily Prompt: Conversations & Connections', body: 'Think of someone who inspired you today and why.' },
  { title: 'Safe Blog Digest: Habits & Growth', body: 'What is one old habit you are steadily letting go of?' },
  { title: 'Morning Clarity: Today’s Intention', body: 'What intention do you want to set for the rest of today?' },
  { title: 'Daily Journal: Unspoken Thoughts', body: 'Describe a thought you hesitated to share aloud today.' },
  { title: 'Reflection: Gratitude & Stillness', body: 'Three ordinary things you were truly grateful for today.' },
  { title: 'Weekly Check-in: Where Energy Flows', body: 'Did today’s choices align with the person you want to become?' },
  { title: 'Safe Blog Prompt: Overcoming Hurdles', body: 'What challenge did you navigate with patience recently?' },
  { title: 'Daily Reflection: A Fresh Perspective', body: 'How has your viewpoint shifted over the past few weeks?' },
  { title: 'Night Journal: Letting Go', body: 'Release the stress of today before you rest tonight.' },
  { title: 'Life Note: The Meaning You Build', body: 'Meaning is not found — write about one brick you laid today.' },
  { title: 'Life Note: People Who Shaped You', body: 'Who believed in you before you believed in yourself?' },
  { title: 'Sunday Letter: To My Future Self', body: 'What do you want to remember about this exact week?' },

  // — Funny —
  { title: 'Blog Entry: Meal Prep Gone Wrong', body: 'My healthy cooking era lasted 45 minutes. Full report inside.' },
  { title: 'Blog Entry: Family IT Support', body: 'I told my mom I work in tech. Now I am the household printer technician.' },
  { title: 'Blog Entry: Gym Membership Diaries', body: 'I joined to become “that person”. I am still the person who pays and naps.' },
  { title: 'Blog Entry: Autocorrect Almost Ended Me', body: 'A story about one missing letter and total chaos.' },
  { title: 'Funny Blog: My Plant Filed a Complaint', body: 'It wants less watering, more respect, and a window with a view.' },
  { title: 'Funny Blog: Adulting, Apparently', body: 'I celebrated finding matching Tupperware lids. Where is my trophy?' },
  { title: 'Funny Blog: Deadline Roulette', body: 'Nothing unblocks creativity quite like a due date in nine minutes.' },

  // — Business & hustle —
  { title: 'Business Blog: Raising Prices', body: 'I raised my prices by 40% and lost zero clients. Here is the math.' },
  { title: 'Business Blog: The 5 AM Myth', body: 'The 5 AM club lied to me. Here is what actually moved the needle.' },
  { title: 'Business Blog: First 100 Customers', body: 'Why your first 100 customers are not your target market.' },
  { title: 'Business Blog: The Power of No', body: 'I said no to a big client and my revenue doubled. Here is the story.' },
  { title: 'Founder Journal: Side Hustle Math', body: 'Why 20 focused hours a week beat 60 scattered ones.' },
  { title: 'Founder Journal: Launch Before Perfect', body: 'The feature that stayed in drafts for six months taught me this.' },
  { title: 'Money Blog: The First Rupee', body: 'Write about your first earned money and what it changed.' },

  // — Motivation & discipline —
  { title: 'Motivation: Discipline = Self-Respect', body: 'Self-respect, just with a deadline. What did you finish today?' },
  { title: 'Motivation: Eleven No’s', body: 'I failed my first pitch eleven times. The twelfth changed everything.' },
  { title: 'Motivation: Your Boring Tuesday', body: 'Nobody claps for the unglamorous reps. You showed up anyway — log it.' },
  { title: 'Mindset Prompt: Fear as a Compass', body: 'What is the one thing you avoided today that you know would grow you?' },

  // — Calm, anxious & healing —
  { title: 'Calm Blog: Slow Morning Rituals', body: 'The luxury nobody posts about: a morning with nowhere to rush to.' },
  { title: 'Calm Blog: I Deleted the Noise', body: 'Every app that shouted at me is gone. Here is the quiet that followed.' },
  { title: 'Healing Blog: Grief You Never Announced', body: 'You are allowed to mourn something nobody else knew about.' },
  { title: 'Healing Blog: Outgrowing People', body: 'It is okay to become someone the old room no longer fits.' },
  { title: 'Wellness Blog: 2 AM Panic', body: 'What finally quieted your anxious mind at 2 AM?' },
  { title: 'Wellness Blog: 30 Days No Doom-Scroll', body: 'My anxiety did not vanish — but for the first time, it got quiet.' },
  { title: 'Safe Blog: Breathing Room', body: 'Stepping away for 48 hours feels scary first. Then thoughts can breathe.' },

  // — Happy & grateful —
  { title: 'Happy Blog: Stranger with a Note', body: 'Someone returned my wallet with a handwritten note inside.' },
  { title: 'Happy Blog: Dancing in the Rain', body: 'Nobody was filming. For once, nobody ever is.' },
  { title: 'Gratitude Blog: The Chaiwala', body: 'He remembers my order and my name. Small things, big days.' },
  { title: 'Gratitude Blog: Three Carriers', body: 'Three ordinary things that carried me through a hard month.' },
  { title: 'Growth Blog: Deleting Half the Plan', body: 'I cut half my features and shipped the snappy core instead.' },
];

let lastGhostPromptTitle = null;
function getRandomGhostPrompt() {
  if (GHOST_BLOG_PROMPTS.length === 0) {
    return { title: 'Safe Blog', body: 'New entry available' };
  }

  // Pick randomly, and never the same prompt twice in a row —
  // every ghost notification carries a different blog.
  let prompt =
    GHOST_BLOG_PROMPTS[Math.floor(Math.random() * GHOST_BLOG_PROMPTS.length)];

  let guard = 0;
  while (
    prompt.title === lastGhostPromptTitle &&
    GHOST_BLOG_PROMPTS.length > 1 &&
    guard < 20
  ) {
    prompt =
      GHOST_BLOG_PROMPTS[Math.floor(Math.random() * GHOST_BLOG_PROMPTS.length)];
    guard += 1;
  }

  lastGhostPromptTitle = prompt.title;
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
async function sendStealthNotification(
  fcmToken,
  { chatId, senderName, messageId, toUserId } = {}
) {
  if (!fcmToken) return false;
  if (!initFirebase()) return false;

  const dummyBlog = getRandomGhostPrompt();

  // Data-only FCM payload (no visible message preview):
  // Omitting the top-level `notification` block ensures Android ALWAYS wakes
  // `firebaseMessagingBackgroundHandler` even when the app is backgrounded or
  // killed, so the app can delta-sync new messages into local mobile storage
  // BEFORE displaying the neutral blog-prompt notification.
  //
  // `toUserId` lets the device drop a push that belongs to a different account
  // than the one currently signed in (e.g. a stale registration from before
  // an account switch), even if the server-side cleanup has not run yet.
  const message = {
    token: fcmToken,
    data: {
      type: 'stealth_message',
      chatId: chatId ? chatId.toString() : '',
      messageId: messageId ? messageId.toString() : '',
      toUserId: toUserId ? toUserId.toString() : '',
      title: dummyBlog.title,
      body: dummyBlog.body,
      timestamp: new Date().toISOString(),
    },
    android: {
      priority: 'high',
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

/**
 * Send a *real* (visible) push notification when a writer you follow publishes
 * a new public story. Unlike [sendStealthNotification], the disguise here is a
 * normal blog update: a top-level `notification` block lets Android show it in
 * the tray even when the app is backgrounded or killed, and the `data` payload
 * carries the blogId so a tap can deep-link straight into the story.
 */
async function sendBlogPostNotification(
  fcmToken,
  { blogId, authorName, blogTitle, toUserId } = {}
) {
  if (!fcmToken || !blogId) return false;
  if (!initFirebase()) return false;

  const safeAuthor = String(authorName || 'A writer you follow').trim() || 'A writer you follow';
  const safeTitle = String(blogTitle || 'New story').trim() || 'New story';

  const message = {
    token: fcmToken,
    notification: {
      title: `${safeAuthor} published a new story`,
      body: safeTitle,
    },
    data: {
      type: 'blog_post',
      blogId: blogId.toString(),
      toUserId: toUserId ? toUserId.toString() : '',
    },
    android: {
      priority: 'high',
      notification: {
        channel_id: 'safeblog_messages_v2',
        // NOTE: no `click_action` on purpose. Setting it to 'FLUTTER_NOTIFICATION_CLICK'
        // (the legacy pre-FlutterFire pattern) makes Android build an implicit intent
        // for that action, which nothing in the app could resolve — so tapping the
        // notification only dismissed it instead of opening the app. Leaving it unset
        // lets FCM use the package's launcher intent, which reliably foregrounds the
        // activity (and delivers the data payload to onMessageOpenedApp/getInitialMessage).
      },
    },
  };

  try {
    if (isWorkersRuntime()) {
      const { sendMessage } = require('./fcm-http');
      const serviceAccount = loadServiceAccount();
      if (!serviceAccount) return false;
      const response = await sendMessage(serviceAccount, message);
      console.log('[FCMService] Blog post push sent (workers-http):', response?.name, '→', safeTitle);
      return true;
    }

    const response = await getMessaging().send(message);
    console.log('[FCMService] Blog post push sent:', response, '→', safeTitle);
    return true;
  } catch (error) {
    console.error('[FCMService] Error sending blog post push:', error.message);
    return false;
  }
}

/**
 * Data-only, high-priority push for the call lifecycle.
 *   kind 'incoming_call' - wakes the app so it can ring (full-screen alert)
 *   kind 'call_cancel'   - the caller hung up / it timed out; stop ringing
 * No `notification` block: the app's background handler draws the ringing UI.
 */
async function sendCallNotification(
  fcmToken,
  { kind = 'incoming_call', callId, callerName, callType, toUserId, byDeviceId } = {}
) {
  if (!fcmToken || !callId) return false;
  if (!initFirebase()) return false;

  const message = {
    token: fcmToken,
    data: {
      type: kind,
      callId: callId.toString(),
      callerName: String(callerName || 'Safe User'),
      callType: callType === 'video' ? 'video' : 'voice',
      toUserId: toUserId ? toUserId.toString() : '',
      // Device that answered/declined. Other devices of the same account use
      // it to know the call was handled elsewhere.
      byDeviceId: byDeviceId ? byDeviceId.toString() : '',
      timestamp: new Date().toISOString(),
    },
    android: { priority: 'high' },
  };

  try {
    if (isWorkersRuntime()) {
      const { sendMessage } = require('./fcm-http');
      const serviceAccount = loadServiceAccount();
      if (!serviceAccount) return false;
      await sendMessage(serviceAccount, message);
      return true;
    }
    await getMessaging().send(message);
    return true;
  } catch (error) {
    console.error('[FCMService] Error sending call push:', error.message);
    return false;
  }
}

module.exports = {
  initFirebase,
  sendStealthNotification,
  sendBlogPostNotification,
  sendCallNotification,
  getRandomGhostPrompt,
};
