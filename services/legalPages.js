/**
 * Public legal pages required for Google Play distribution:
 *   GET /privacy            (alias /privacy-policy)
 *   GET /account-deletion   (alias /delete-account)
 *   GET /terms
 *
 * These are plain server-rendered HTML with no external assets so they load
 * anywhere (Cloudflare Worker, Vercel or local dev) without a front-end build.
 */

const SUPPORT_EMAIL = 'himanshuapps.dev@gmail.com';
const APP_NAME = 'Safe Blog';
const EFFECTIVE_DATE = '17 December 2026';

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function layout({ title, body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)} · ${APP_NAME}</title>
<meta name="description" content="${escapeHtml(title)} for ${APP_NAME}" />
<style>
  :root {
    color-scheme: dark light;
    --bg: #121317;
    --card: #1b1d23;
    --text: #f4f1ea;
    --muted: #b7b3a9;
    --gold: #f5a623;
    --border: #2d3039;
  }
  @media (prefers-color-scheme: light) {
    :root {
      --bg: #faf8f4;
      --card: #ffffff;
      --text: #1e1c18;
      --muted: #5f5a50;
      --gold: #b06f00;
      --border: #e7e1d6;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    line-height: 1.65;
  }
  header {
    border-bottom: 1px solid var(--border);
    padding: 22px 20px;
  }
  header .wrap, main, footer .wrap { max-width: 820px; margin: 0 auto; }
  header a { color: var(--gold); text-decoration: none; font-weight: 700; font-size: 18px; }
  header nav { margin-top: 10px; display: flex; flex-wrap: wrap; gap: 16px; font-size: 14px; }
  header nav a { color: var(--muted); font-weight: 500; font-size: 14px; }
  main {
    padding: 28px 20px 48px;
  }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 16px;
    padding: 26px 24px;
  }
  h1 { margin: 0 0 6px; font-size: 28px; line-height: 1.25; }
  h2 { margin: 30px 0 8px; font-size: 19px; }
  h3 { margin: 20px 0 6px; font-size: 16px; }
  p, li { color: var(--text); font-size: 15px; }
  .meta { color: var(--muted); font-size: 13px; margin: 0 0 18px; }
  .muted { color: var(--muted); }
  ul { padding-left: 22px; }
  li { margin: 6px 0; }
  a { color: var(--gold); }
  strong { font-weight: 700; }
  code {
    background: rgba(127, 127, 127, 0.16);
    padding: 1px 5px;
    border-radius: 5px;
    font-size: 13px;
  }
  footer {
    border-top: 1px solid var(--border);
    padding: 22px 20px 34px;
    color: var(--muted);
    font-size: 13px;
  }
</style>
</head>
<body>
<header>
  <div class="wrap">
    <a href="/">${APP_NAME}</a>
    <nav>
      <a href="/privacy">Privacy Policy</a>
      <a href="/account-deletion">Account Deletion</a>
      <a href="/terms">Terms of Use</a>
      <a href="mailto:${SUPPORT_EMAIL}">Contact</a>
    </nav>
  </div>
</header>
<main>
  <div class="card">
    ${body}
  </div>
</main>
<footer>
  <div class="wrap">
    &copy; ${new Date().getFullYear()} ${APP_NAME}. Contact:
    <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>
  </div>
</footer>
</body>
</html>`;
}

function privacyPolicyHtml() {
  const body = `
<h1>Privacy Policy</h1>
<p class="meta">Last updated: ${EFFECTIVE_DATE} · Applies to the ${APP_NAME} Android app (package <code>com.safeblog.mobile</code>) and its services.</p>

<p>${APP_NAME} is a journaling/blog app with a private messaging and calling area. This policy explains what information we collect, why we collect it, how it is used and the choices you have. By using ${APP_NAME} you agree to this policy.</p>

<h2>1. Information we collect</h2>

<h3>Account information</h3>
<ul>
  <li><strong>Email address and username</strong> — required to create and recover your account.</li>
  <li><strong>Display name, bio, profile photo/avatar, profile colour and emoji status</strong> — optional profile details you choose to add.</li>
  <li><strong>Optional profile fields</strong> such as phone number, birthday, saved music and gifts if you enter them in the app.</li>
  <li><strong>Google account information</strong> (your Google account ID, email address and basic profile name) when you choose to sign in with Google.</li>
  <li><strong>Authentication data</strong> — your Blog PIN and Safe PIN are stored as one-way salted hashes, never as plain text. If you enable two-step verification, your second password is also stored as a hash.</li>
</ul>

<h3>Content you create or send</h3>
<ul>
  <li><strong>Blog content</strong> — entries, drafts, titles, moods, comments, likes, bookmarks, follows and notifications.</li>
  <li><strong>Private and group communications</strong> — messages, photos, videos, voice notes, documents, GIFs, stickers, reactions, replies, forwards, group details and invite codes, and status updates.</li>
  <li><strong>Call information</strong> — voice/video call history (caller, recipient, time, duration, missed/declined status) and connection signalling data needed to establish calls.</li>
  <li><strong>Scheduled content and automation</strong> — scheduled messages, quick-reply templates, auto-reply messages and assistant/bot settings.</li>
  <li><strong>Reports you submit</strong> — the type of content reported, the reported user's username/ID, any content ID, the description you write and the time of the report, used to moderate abuse.</li>
  <li><strong>Preferences</strong> — privacy audiences, blocked users, notification settings, chat appearance settings, auto-delete settings and auto-lock settings.</li>
</ul>

<h3>Device and technical information</h3>
<ul>
  <li><strong>Push notification token</strong> (Firebase Cloud Messaging) so we can deliver notifications to your device.</li>
  <li><strong>Device session information</strong> — device name, platform, device identifier, IP address, user-agent and last-seen time, used to show active sessions and help protect your account.</li>
  <li><strong>Presence information</strong> — when you were last active and whether you are online (you can hide this in Privacy and Security).</li>
  <li><strong>Basic server logs</strong> — IP address, request timestamps and technical errors needed to operate and secure the service.</li>
</ul>

<p>We do <strong>not</strong> collect your precise location, contacts list, calendar, SMS or call logs from your phone. We do not show ads and we do not sell your personal data.</p>

<h2>2. How we use information</h2>
<ul>
  <li>To create and secure your account and verify your PIN or Google sign-in.</li>
  <li>To provide the blog, private and group messaging, status, calling, presence, search and notification features.</li>
  <li>To sync your data across devices and sessions.</li>
  <li>To enforce your privacy settings and block list and to prevent abuse, fraud and unauthorised access.</li>
  <li>To review reports of abusive users or objectionable content and take moderation action (remove content, suspend or terminate accounts).</li>
  <li>To operate optional AI features (smart replies, summaries, translation, captions and command parsing) when you use them.</li>
  <li>To respond to support requests and comply with applicable law.</li>
</ul>

<h2>3. Permissions the app requests</h2>
<ul>
  <li><strong>Camera and microphone</strong> — to take photos/videos, record voice messages and make voice/video calls. Only used when you start the relevant action.</li>
  <li><strong>Photos / media selection</strong> — handled through the Android system photo picker or document picker; the app only receives the files you select.</li>
  <li><strong>Notifications</strong> — to deliver message alerts, call alerts and optional daily writing reminders.</li>
  <li><strong>Bluetooth / audio routing</strong> — to route call audio to a Bluetooth headset when one is connected.</li>
  <li><strong>Foreground service (microphone/camera)</strong> — keeps an active call connected while the app is in the background. A visible ongoing-call notification is shown while it runs.</li>
  <li><strong>Full-screen notification intent</strong> — used only to show the incoming-call screen when a call arrives while the phone is locked or the app is in the background.</li>
</ul>
<p>You can deny or revoke permissions in Android Settings. Features that need a denied permission will not work, but the rest of the app remains available.</p>

<h2>4. How information is shared</h2>
<p>We do not sell your personal data. Information is shared only as needed to run the service:</p>
<ul>
  <li><strong>With other users</strong> — when you post a public blog entry/comment, update a status, send a message or make a call, the recipients and people allowed by your privacy settings can see that content and your profile details.</li>
  <li><strong>Service providers</strong> that host and process data for us: MongoDB Atlas (database hosting), Cloudflare Workers and Vercel (application hosting), Google Firebase Cloud Messaging and Google Sign-In (notifications and sign-in), Cloudinary (media hosting for videos and some profile/status media), Giphy or Tenor (GIF search), and NVIDIA NIM (AI features, when enabled and used). These providers process data on our behalf or to deliver the specific feature you request.</li>
  <li><strong>Link previews</strong> — when you send or open a link, the app or server may fetch public metadata (such as page title and image) from that website to show a preview.</li>
  <li><strong>Legal and safety reasons</strong> — we may disclose information if required by law or if necessary to protect the rights, safety and security of our users and the service.</li>
</ul>

<h2>5. Storage, security and encryption</h2>
<ul>
  <li>All network traffic between the app and our servers uses encrypted HTTPS/TLS connections.</li>
  <li>PINs and passwords are stored as salted hashes. Sensitive local values on your device are kept in secure storage where available.</li>
  <li>Messages and media are stored on our servers so they can be delivered to recipients and synced to your devices. <strong>Messages are not end-to-end encrypted</strong> — please do not use the app to share information you would not want stored on a server.</li>
  <li>We use access controls and industry-standard safeguards, but no method of transmission or storage is completely secure.</li>
</ul>

<h2>6. Data retention and deletion</h2>
<ul>
  <li>You can delete your account at any time inside the app: unlock the private area with your Safe PIN, open <strong>Settings → Privacy and Security → Delete my account → Delete account now</strong> and confirm with your Safe PIN.</li>
  <li>You can also request deletion from our web page: <a href="/account-deletion">${APP_NAME} Account Deletion</a>.</li>
  <li>When your account is deleted, we permanently remove your account record, profile, blog entries, comments, notifications, private and group chats and messages you participated in, statuses, call logs, scheduled items, templates, device sessions and stored media associated with your account.</li>
  <li>Residual copies may remain in encrypted backups or logs for up to 30 days before being overwritten, and we may retain limited records where required by law.</li>
  <li>Reports you submitted about other users or content may be retained for up to 12 months for safety and moderation purposes, and reports about you may be retained as required to enforce our Terms.</li>
  <li>You can optionally configure your account to be deleted automatically after a chosen period of inactivity (Settings → Privacy and Security → Delete my account → If away for…).</li>
</ul>

<h2>7. Children's privacy</h2>
<p>${APP_NAME} is not directed to children under 13 years of age (or under 16 where required by local law). We do not knowingly collect personal information from children. If you believe a child has provided us with personal information, contact us at <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> and we will delete it.</p>

<h2>8. Your rights and choices</h2>
<ul>
  <li>Access and update your profile from the app's profile/settings screens.</li>
  <li>Control who can see your last seen, profile photo, bio, phone number, birthday, messages, calls and other details in Privacy and Security.</li>
  <li>Block other users, clear chats, clear cached media and log out from Settings.</li>
  <li>Delete your account and data using the in-app or web options above.</li>
  <li>Contact us at <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> to exercise applicable data-protection rights (access, correction, deletion, objection or portability).</li>
</ul>

<h2>9. International transfers</h2>
<p>Our service providers may store and process information in countries other than your own. We rely on appropriate safeguards where required by law.</p>

<h2>10. Changes to this policy</h2>
<p>We may update this policy from time to time. The updated version will be posted on this page with a new "Last updated" date. Important changes may also be announced in the app.</p>

<h2>11. Contact us</h2>
<p>Questions or requests about this policy or your data: <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a></p>
`;
  return layout({ title: 'Privacy Policy', body });
}

function accountDeletionHtml() {
  const body = `
<h1>Account Deletion</h1>
<p class="meta">Last updated: ${EFFECTIVE_DATE} · ${APP_NAME} (package <code>com.safeblog.mobile</code>)</p>

<p>This page explains how to permanently delete your ${APP_NAME} account and the data associated with it. You can delete your account directly inside the app or by contacting us.</p>

<h2>Option 1 — Delete from inside the app (fastest)</h2>
<ol>
  <li>Open ${APP_NAME}.</li>
  <li>Enter your <strong>Safe PIN</strong> on the PIN screen to open the private area.</li>
  <li>Open the menu and go to <strong>Settings → Privacy and Security</strong>.</li>
  <li>Scroll to <strong>Delete my account</strong> and tap <strong>Delete account now</strong>.</li>
  <li>Confirm with your Safe PIN. Your account is deleted immediately and you are returned to the welcome screen.</li>
</ol>
<p>If you cannot unlock the private area, use Option 2.</p>

<h2>Option 2 — Request deletion by email</h2>
<p>Send an email from the address linked to your account to <a href="mailto:${SUPPORT_EMAIL}?subject=Safe%20Blog%20account%20deletion%20request">${SUPPORT_EMAIL}</a> with the subject <strong>"Account deletion request"</strong> and include your username and/or login email address. We may ask you to verify ownership of the account. Verified requests are processed within 7 days (usually much sooner).</p>

<h2>What gets deleted</h2>
<ul>
  <li>Your account record: email, username, display name, bio, profile photo, profile settings and optional profile fields.</li>
  <li>Your blog entries, drafts, comments, likes, bookmarks, follows and notifications.</li>
  <li>Your private and group chats, messages, photos, videos, voice notes, documents, GIFs, stickers and reactions associated with your account.</li>
  <li>Your status updates, call history, scheduled messages, templates, auto-reply settings and assistant/bot data.</li>
  <li>Your device sessions and push notification token.</li>
  <li>Media files stored for your messages and statuses.</li>
</ul>

<h2>What may be kept</h2>
<ul>
  <li>Encrypted backups and technical logs may retain residual copies for up to 30 days before being overwritten or deleted.</li>
  <li>We may retain limited records where required by applicable law or to resolve fraud/security disputes.</li>
  <li>Content that other users received from you before deletion (for example messages delivered to their devices) may remain on their devices or accounts.</li>
  <li>Abuse reports you submitted or that were submitted about you may be retained for up to 12 months for safety, moderation and legal compliance.</li>
</ul>

<h2>Questions</h2>
<p>Contact <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>. See also our <a href="/privacy">Privacy Policy</a>.</p>
`;
  return layout({ title: 'Account Deletion', body });
}

function termsHtml() {
  const body = `
<h1>Terms of Use</h1>
<p class="meta">Last updated: ${EFFECTIVE_DATE} · Applies to ${APP_NAME} (package <code>com.safeblog.mobile</code>)</p>

<p>By downloading or using ${APP_NAME}, you agree to these Terms of Use and to our <a href="/privacy">Privacy Policy</a>. If you do not agree, please do not use the app.</p>

<h2>1. Eligibility</h2>
<p>You must be at least 13 years old (or 16 where required by local law) to use ${APP_NAME}. You are responsible for keeping your PINs, password and device secure.</p>

<h2>2. Acceptable use</h2>
<p>You may use ${APP_NAME} to write blog entries and communicate privately with other users. You must not:</p>
<ul>
  <li>Post or send content that is illegal, harmful, threatening, harassing, hateful, sexually exploitative of minors, violent, defamatory or infringing on others' rights.</li>
  <li>Impersonate others, spam, scam, distribute malware or attempt to steal accounts or PINs.</li>
  <li>Use the app to bully, stalk, threaten or abuse any person.</li>
  <li>Probe, attack, overload or reverse-engineer the service or bypass security features.</li>
</ul>
<p>There is <strong>zero tolerance for objectionable content or abusive behaviour</strong>. We may remove content and suspend or terminate accounts that violate these rules.</p>

<h2>3. User-generated content and safety tools</h2>
<ul>
  <li>You keep ownership of the content you create. You give us a limited licence to host, store, transmit and display it solely to operate the app for you.</li>
  <li>You can block users from their profile or chat screens; blocked users cannot message or call you through the app.</li>
  <li>You can report abusive users, messages, chats or other content from inside the app: open the chat menu (three dots) and choose <strong>Report abuse or content</strong>, or go to <strong>Settings → Help → Report Abuse or Content</strong>. You can also email <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>. We review reports and may remove content or suspend or terminate accounts.</li>
  <li>You can delete individual chats, clear chat history and delete your account at any time.</li>
</ul>

<h2>4. Privacy and notifications</h2>
<p>${APP_NAME} includes a PIN-protected private area. You are responsible for who you share your PINs with. System notifications may show neutral text to protect your privacy; you can change notification settings in the app.</p>

<h2>5. Service availability and changes</h2>
<p>We work to keep ${APP_NAME} available but the service is provided "as is" and "as available" without warranties of any kind. We may change, suspend or discontinue features, and we may update these terms by posting a new version on this page.</p>

<h2>6. Limitation of liability</h2>
<p>To the extent permitted by law, ${APP_NAME} and its operators are not liable for indirect, incidental or consequential damages, loss of data, or losses arising from your use of the app or from other users' content.</p>

<h2>7. Termination</h2>
<p>You may stop using the app and delete your account at any time. We may suspend or terminate access for violations of these terms or illegal activity.</p>

<h2>8. Contact</h2>
<p>Questions about these terms: <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a></p>
`;
  return layout({ title: 'Terms of Use', body });
}

module.exports = {
  SUPPORT_EMAIL,
  privacyPolicyHtml,
  accountDeletionHtml,
  termsHtml,
};
