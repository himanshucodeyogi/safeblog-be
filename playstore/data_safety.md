# Safe Blog — Google Play Data Safety Form Answers

Use this as a guide when filling **Play Console → Policy → App content → Data safety**.
It reflects the current code in this repository (Safe Blog 2.5.0, package `com.safeblog.mobile`).
If you disable a feature (for example remove the AI key or switch off Cloudinary), update the form.

> **Key definitions (Google Play):** *Collected* = data leaves the device. *Shared* = data is
> transferred to a third party. Service providers that only process data on your behalf under a
> data-processing agreement (MongoDB Atlas, Cloudflare, Vercel) are normally described as collected
> only; if you do not have such an agreement or are unsure, disclose them as **Shared**. Data is
> always **encrypted in transit** (HTTPS/WSS/TLS).

---

## Top-level questions

| Question | Answer |
| --- | --- |
| Does your app collect or share any of the required user data types? | **Yes** |
| Is all of the user data collected by your app encrypted in transit? | **Yes** |
| Do you provide a way for users to request that their data be deleted? | **Yes** |
| Deletion request URL (for accounts) | `https://safeblog-be.wearepartnerha.workers.dev/account-deletion` |
| Does your app sell user data? | **No** |
| Does your app share user data with third parties for advertising/marketing? | **No** |
| Does your app contain ads? | **No** |
| Do you have an independent security review? | **No** |
| Can users create an account in the app? | **Yes** (username/email + Blog PIN + Safe PIN, optional Google Sign-In) |

---

## Data types — collected / shared

Legend: **Req.** = required to use the app; **Opt.** = only if the user chooses the feature/enters it.

### Personal info

| Data type | Collected | Shared | Optional? | Purposes | Notes |
| --- | --- | --- | --- | --- | --- |
| Name | Yes | No | Opt. | App functionality, Account management | Display name; Google profile name if Google Sign-In |
| Email address | Yes | No | Req. (or via Google) | App functionality, Account management, Fraud prevention/security/legal compliance | Login, account recovery, security alerts |
| User IDs | Yes | No | Req. | App functionality, Account management, Security | Username, internal user ID, Google account ID |
| Phone number | Yes | No | Opt. | App functionality | Only if the user fills the optional profile phone field |
| Other info | Yes | No | Opt. | App functionality, Personalization | Bio, birthday, saved music names, profile colour, emoji status, preferences/settings |

### Messages

| Data type | Collected | Shared | Optional? | Purposes | Notes |
| --- | --- | --- | --- | --- | --- |
| Emails | No | No | — | The app does not access your email inbox | |
| SMS or MMS | No | No | — | Not requested | |
| In-app messages | Yes | **Yes (NVIDIA NIM, only when AI features are used)** — otherwise No | Opt. | App functionality, Fraud prevention/security/legal compliance | Private/group messages, status updates, comments and bot/assistant messages are stored on our servers (not E2E encrypted). If the user taps AI features (smart replies, summary, translation, caption, AI command), the relevant text is sent to NVIDIA NIM for processing. If AI is disabled in production, remove the NVIDIA NIM sharing row/selection. |

### Photos and videos

| Data type | Collected | Shared | Optional? | Purposes | Notes |
| --- | --- | --- | --- | --- | --- |
| Photos | Yes | Yes — Cloudinary | Opt. | App functionality | Profile/avatar, status images, chat photos, blog images; media may be stored in MongoDB GridFS or Cloudinary |
| Videos | Yes | Yes — Cloudinary | Opt. | App functionality | Chat/status videos hosted on Cloudinary |

### Audio

| Data type | Collected | Shared | Optional? | Purposes | Notes |
| --- | --- | --- | --- | --- | --- |
| Voice or sound recordings | Yes | No (relayed via WebRTC/TURN during calls) | Opt. | App functionality | Voice messages (stored with chat media) and live call audio (relayed in real time, not recorded by us) |
| Music files | No | No | — | "Saved music" is only a text name the user types | |

### Files and docs

| Data type | Collected | Shared | Optional? | Purposes | Notes |
| --- | --- | --- | --- | --- | --- |
| Files and docs | Yes | No | Opt. | App functionality | Document attachments picked with the Android document picker |

### Location

| Data type | Collected | Shared | Optional? |
| --- | --- | --- | --- |
| Approximate location | No | No | — |
| Precise location | No | No | — |

The app does **not** request location permission. IP addresses are recorded only in device-session
and security logs (see "Device or other IDs"/"Other actions").

### App activity

| Data type | Collected | Shared | Optional? | Purposes | Notes |
| --- | --- | --- | --- | --- | --- |
| App interactions | Yes | No | Req. | App functionality, Fraud prevention/security/legal compliance | Likes, comments, follows, bookmarks, call history, block/mute lists, notification preferences |
| In-app search history | Yes | Yes — Giphy/Tenor (GIF search terms only) | Opt. | App functionality | User search queries and GIF searches; GIF query text is sent to the configured GIF provider |
| Other user-generated content | Yes | No | Opt. | App functionality, Fraud prevention/security/legal compliance | Blog entries/drafts, statuses, comments, profile content, reports submitted |
| Other actions | Yes | No | Req. | App functionality, Fraud prevention/security/legal compliance | Abuse reports (type, reported user/content, description), privacy settings, device sessions |

### App info and performance

| Data type | Collected | Shared | Notes |
| --- | --- | --- | --- |
| Crash logs | No | No | No crash-reporting SDK (no Crashlytics/Sentry) is bundled |
| Diagnostics | No | No | Standard server request/error logs are kept for security and operation only; not shared or used for analytics |
| Other app performance data | No | No | |

### Device or other IDs

| Data type | Collected | Shared | Optional? | Purposes | Notes |
| --- | --- | --- | --- | --- | --- |
| Device or other IDs | Yes | Yes — Google Firebase Cloud Messaging (push token) | Req. (for notifications) | App functionality, Fraud prevention/security/legal compliance | Device name/platform/ID for active-session management; FCM token for push notifications. **Not** used for advertising or tracking; no advertising ID is collected. |

### Not collected at all

Financial info, Health & fitness, Calendar, Contacts, Web browsing history, Installed apps.

---

## Third-party services that receive data

| Provider | Data | When | Role |
| --- | --- | --- | --- |
| MongoDB Atlas | All account/content data listed above | Always (storage) | Data processor / hosting |
| Cloudflare Workers + Durable Objects (+ TURN for calls) | All API traffic, call signalling/relay | Always | Hosting / data processor |
| Vercel (if the Vercel deployment is still active) | API traffic | If used | Hosting / data processor |
| Google Firebase Cloud Messaging | FCM push token, notification payloads | If notifications enabled | Processor — push delivery |
| Google Sign-In | Google account ID, email, name, ID token | If user chooses Google Sign-In | Sign-in verification |
| Cloudinary | Photos/videos uploaded to chats, statuses, profiles | When user uploads media | Media hosting (transfer of user content) |
| Giphy / Tenor | GIF search query text | When user searches GIFs | Search provider |
| NVIDIA NIM | Text sent to AI tools | Only when user invokes smart replies/summary/translation/caption/command | AI processing |
| Link preview target website | The URL the user shares | When a link preview is fetched | Public metadata fetch |

No advertising networks, analytics SDKs, data brokers or crash reporters are integrated.
**We do not sell personal data.**

---

## Data retention & deletion (what to write in the form)

- Users can delete their account **inside the app**: Safe PIN → Settings → Privacy and Security →
  Delete my account → Delete account now (confirmation with Safe PIN).
- Users can also use the web page:
  `https://safeblog-be.wearepartnerha.workers.dev/account-deletion` or email
  `himanshuapps.dev@gmail.com`.
- Deleting an account removes the account record, profile, blog entries/drafts, comments,
  notifications, private/group chats and messages, statuses, call logs, scheduled messages,
  templates, device sessions, push token and stored media.
- Residual copies in encrypted backups/logs may persist up to 30 days; abuse reports may be kept up
  to 12 months for safety/moderation/legal reasons; content already delivered to other users'
  devices can remain there.
- Optional inactivity auto-delete is available in Privacy and Security.
