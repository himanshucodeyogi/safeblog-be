# Safe Blog — App Content Declarations & Permission Justifications

Copy-paste text for **Play Console → Policy → App content** and the permission declaration forms.

---

## 1. App access (reviewer access)

The app opens on a **lock screen** and needs an account + PIN. Select **"Yes — any part of your app
is restricted"** in App access and provide the dedicated demo account below (never share your
personal account).

Demo account — **created and verified on the production backend** (2026-12-17):

| Field | Value |
| --- | --- |
| Name | `Reviewer demo account` |
| Username | `safeblog_reviewer` |
| Email | `himanshuapps.dev+reviewer@gmail.com` |
| Password field in Play Console | `1357 (Blog PIN) / 2580 (Safe PIN)` |
| Blog PIN (public journal) | `1357` → unlocks DECOY blog area |
| Safe PIN (private chat/calls) | `2580` → unlocks SECRET chat area |
| Two-step verification | OFF (do not enable it on this account) |

**"Any other information required to access your app" field** (Play Console limit 500 characters — paste this 416-character version):

```
Enter username safeblog_reviewer, then a 4-digit PIN on the keypad (no password; it unlocks automatically):
- PIN 1357 opens the public journal/blog area.
- PIN 2580 opens the private chat/calls area. To switch from blog to chat: Profile tab > lock icon (top right), then enter username + PIN 2580.
Report abuse: chat 3-dot menu or Help. Delete account: side menu > Settings > Delete Account (confirm with PIN 2580).
```

**Longer instructions text for the reviewer** (850 characters, for reference / if a longer field is available):

```
Safe Blog needs a username and a 4-digit PIN. Demo account username: safeblog_reviewer

1. On first launch tap "Unlock with PIN" (or "Log in" at top right).
2. Enter username safeblog_reviewer, then tap PIN 1357 on the keypad. It unlocks automatically to the public journal/blog area (Today, Explore, Calendar, Profile).
3. To open private chats/calls: in the blog area go to Profile tab and tap the lock icon (top right) to return to the PIN screen, then enter safeblog_reviewer and PIN 2580. After a short sync screen the chat area opens (chats, groups, Status, Calls, side menu with Settings and Help).
4. Report abuse: chat 3-dot menu > "Report abuse or content", or side menu > Help > "Report Abuse or Content".
5. Delete account: side menu > Settings > Privacy and Security > Delete my account > Delete account now (confirm with Safe PIN 2580).
```

> Note: the lock screen auto-submits on the 4th digit (there is no unlock button), and the
> sign-up button is labelled "Set up new account with Dual PINs" — do not ask reviewers to create
> an account; the demo account above has everything. If the Play Console password field rejects
> spaces/slashes, enter `2580` there (both PINs are in the instructions).

---

## 2. Ads, monetisation, declarations

| Declaration | Answer |
| --- | --- |
| Does your app contain ads? | **No** (no ad SDKs in `pubspec.yaml` or merged manifest) |
| In-app purchases / subscriptions? | **No** |
| Advertising ID | **No** — no `AD_ID` permission / no Google Play Services Ads dependency |
| Government app? | **No** |
| News app? | **No** |
| Financial features? | **No** |
| Health / medical features? | **No** |
| COVID-19 contact tracing? | **No** |
| Data safety | See `data_safety.md` |
| Play App Signing | **Enabled** (recommended; upload key SHA-1 in `README.md`) |

---

## 3. Target audience & content

- **Target audience:** 13+ (recommended; do **not** select any under-13 age group and do **not**
  enroll in Designed for Families / Teacher-approved). If you prefer, select 18+ only — but then
  update the "13 and above" wording in `listing.md`, `services/legalPages.js` and Help.
- **Appeals to children?** No.
- **Contains user-generated content / social features?** Yes — public blog posts/comments and
  private/group chat, statuses, profile search and calls.

---

## 4. Content rating (IARC questionnaire) — suggested answers

Category: **Social / Communication** (or **Reference/News/Educational** if you present it only as a
journal; Social/Communication fits the chat/call features honestly).

| Question area | Suggested answer |
| --- | --- |
| Violence (realistic, cartoon, blood, sexual violence) | No |
| Sexuality / nudity | No |
| Profanity / crude humour | No (but see UGC note below) |
| Controlled substances (drugs, alcohol, tobacco) | No |
| Gambling / simulated gambling | No |
| Horror / fear | No |
| User-generated content | **Yes** — users can create blog posts, comments, statuses, messages, profiles |
| Users can interact / communicate | **Yes** — private/group chat, voice/video calls, public comments/follows |
| Users can share personal information | **Yes** — profile bio, optional phone/birthday, messages |
| Shares user's current location | No |
| Digital purchases | No |
| Unrestricted web access / browser | No (links open in external browser via link preview/launcher) |
| Miscellaneous: user can report content/users? | Yes — in-app report from chat menu + Help; block users; Terms of Use |

Expected outcome: **Teen / Mature 17+** depending on your UGC/moderation answers. Be honest: chat
with other users and UGC must be declared. Do not select answers that hide user interaction.

---

## 5. Permission justifications

These are the only sensitive / special permissions in the release manifest
(`mobile/android/app/src/main/AndroidManifest.xml`). Storage/media permissions were intentionally
removed because image/file picking uses the Android system Photo Picker / SAF.

| Permission | Type | Why it is needed | User-visible trigger / disclosure |
| --- | --- | --- | --- |
| `INTERNET` | Normal | Talks to the Safe Blog backend (API, media, SSE, calls, push) | — |
| `ACCESS_NETWORK_STATE` | Normal | Detect online/offline state and network reconnects | — |
| `CHANGE_NETWORK_STATE` | Normal | WebRTC call connectivity / reconnect | — |
| `POST_NOTIFICATIONS` | Runtime (Android 13+) | Message alerts, incoming call alerts and optional daily journal reminders | Android runtime permission prompt on first launch / notifications setup |
| `CAMERA` | Runtime (dangerous) | Taking photos/videos for chat/status/blog attachments and video calls | Runtime prompt when user taps camera/attach/video call |
| `RECORD_AUDIO` | Runtime (dangerous) | Voice messages and voice/video calls | Runtime prompt when user records a voice note or starts a call |
| `MODIFY_AUDIO_SETTINGS` | Normal | Call audio routing / speaker / earpiece during calls | Used only during calls |
| `BLUETOOTH` (maxSdk 30) / `BLUETOOTH_CONNECT` | Normal / Runtime (Android 12+) | Route call audio to a connected Bluetooth headset | Runtime prompt when connecting/starting a call with Bluetooth |
| `FOREGROUND_SERVICE` | Normal | Run active calls while the app is backgrounded | Visible ongoing notification |
| `FOREGROUND_SERVICE_MICROPHONE` | Normal (special declaration) | Keep an active voice/video call running in the background (microphone type) | Visible ongoing call notification + user-started call |
| `FOREGROUND_SERVICE_CAMERA` | Normal (special declaration) | Keep an active video call running in the background (camera type) | Visible ongoing call notification + user-started call |
| `USE_FULL_SCREEN_INTENT` | Special app access | Show the full-screen incoming call screen when a call arrives while the phone is locked or the app is in the background (`fcm_service.dart` sets `fullScreenIntent: true`) | Incoming call notification |
| `WAKE_LOCK` | Normal | Keep the screen/CPU awake during calls and notifications | — |
| `VIBRATE` | Normal | Notification and call vibration alerts | — |
| `RECEIVE_BOOT_COMPLETED` | Normal | Reschedule local daily writing reminder notifications after device reboot (`flutter_local_notifications`) | — |
| `com.google.android.c2dm.permission.RECEIVE` | Normal (added by Firebase Messaging) | Receive FCM push messages | — |
| `.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` | Normal (AndroidX internal) | Keep dynamic broadcast receivers non-exported | — |

Not present (verified in merged manifest): `READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE`,
`READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `READ_MEDIA_AUDIO`, `READ_MEDIA_VISUAL_USER_SELECTED`,
`ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, `READ_CONTACTS`, `READ_SMS`, `READ_CALL_LOG`,
`QUERY_ALL_PACKAGES`, `MANAGE_EXTERNAL_STORAGE`, `REQUEST_INSTALL_PACKAGES`, `AD_ID`.

### 5.1 Foreground service declaration (Play Console → App content / Permissions)

If asked to declare foreground service types, select **Microphone** and **Camera** and paste:

```
Safe Blog uses a foreground service only during an active, user-started voice or video call.
The microphone foreground service keeps the call's audio stream alive when the user switches to
another app or locks the screen; the camera foreground service keeps an active video call alive
in the background. An ongoing notification with the app name/icon is always shown while the
service runs. The service starts only after the user taps the call button and grants the
CAMERA / RECORD_AUDIO runtime permissions, and it stops as soon as the call ends. It is never
used for background recording, monitoring or advertising.
```

Play may ask for a short demo video:
1. Sign in / unlock with Safe PIN → open a chat → tap voice call → grant microphone permission.
2. Show active call → press Home → pull down notification shade → show ongoing call notification.
3. End call → notification disappears. Repeat briefly for video call (camera permission + camera FGS).

### 5.2 Full-screen intent declaration (USE_FULL_SCREEN_INTENT)

Copy for the declaration form (calling/alarm category):

```
Safe Blog uses USE_FULL_SCREEN_INTENT only for incoming voice/video calls. When an authenticated
one-to-one call event arrives over our push/signalling channel while the device is locked or the
app is in the background, a max-importance notification with category CALL and fullScreenIntent
rings the device. To protect the recipient's privacy from shoulder-surfing on the lock screen, the
notification text is a neutral journal-style prompt (no caller name, phone number or message
content) with visibility "secret"; the app validates the recipient's session/PIN and then shows
the incoming call screen with answer/decline actions for that call ID. It is never used for ads,
marketing, reminders or general messages (those use normal notifications).
```

If Play Console shows the "Full-screen intent permission" declaration section, explain the same
and provide a short video: start a call from another account → lock the test phone → incoming call
screen appears → decline/answer.

---

## 6. User-generated content (UGC) policy compliance

Google Play's UGC policy expects apps with user content/social features to have:
- **Terms of Use** and **Privacy Policy** — hosted at/
  `https://safeblog-be.wearepartnerha.workers.dev/terms` and
  `https://safeblog-be.wearepartnerha.workers.dev/privacy` (also backed up in `playstore/legal/`).
  Terms prohibit objectionable content and state zero tolerance for abusive behaviour.
- **In-app reporting** — implemented:
  - Chat screen three-dot menu → **Report abuse or content** (sends chat ID + contact username +
    description).
  - `Settings → Help → Report Abuse or Content` (general report).
  - Backend `POST /api/reports` stores reports in MongoDB (`AbuseReport` collection).
- **Blocking** — existing user block/mute (synced via `/api/chat/privacy`) and conversation mute.
- **Moderation process** — you (developer) must review the `AbuseReport` collection (MongoDB Atlas)
  and act on reports (remove content, suspend/terminate accounts) within a reasonable time
  (recommended: within 24–48 hours for serious reports). Keep a record of actions.
- **Account deletion** — in-app (Safe PIN confirmation) + web page URL.
- **Contact** — `himanshuapps.dev@gmail.com` for reports/escalations.

Recommended before submitting: add a Terms of Use link on the registration/lock screen and
require explicit agreement to Terms & Privacy Policy at sign-up.

---

## 7. Play policy risk notes (important)

### 7.1 Two-interface / "stealth" design
Safe Blog has a public blog/journal interface and a PIN-protected private chat/calls interface, and
notifications use neutral text. This is a privacy feature for the *account owner*, but Google Play's
**Deceptive Behavior / Misrepresentation** policies can flag apps that look like "hidden vault" or
"calculator disguise" apps that conceal functionality from users/reviewers. To minimise risk:
- The store listing is honest: `listing.md` describes **both** journaling and private
  PIN-protected chat/calls, and screenshots show the actual chat UI.
- Never advertise it as "100% hidden", "invisible app", "secret vault", "nobody can tell", or
  "disguised app". Do not call the private area a "calculator" or similar.
- App access instructions tell the reviewer exactly how to reach every feature with the demo PINs.
- Neutral notifications are described as "discreet notifications" (a user-controlled setting), not
  as hiding the app's purpose. In-app Help already explains this.
- If you add any further decoy/hiding behaviour, update the listing and onboarding to disclose the
  app's full functionality plainly; otherwise expect rejection or post-launch suspension.

### 7.2 No false encryption claims
Messages are stored in plaintext in MongoDB (the app does not implement end-to-end encryption;
client-side optional encryption is not guaranteed for all messages). Do **not** write "end-to-end
encrypted", "E2EE", "zero-knowledge", "messages are never stored" or "unhackable" anywhere in the
store listing, screenshots, feature graphic, website or app UI. The Privacy Policy correctly says
messages are not E2E encrypted and are stored on our servers. Doing otherwise risks a
Misrepresentation policy strike.

### 7.3 Data safety accuracy
If you change providers/features (AI, GIF, Cloudinary, analytics, ads), update `data_safety.md`
answers and the Privacy Policy before releasing. Declare account deletion in Data safety and keep
the `/account-deletion` URL live.

### 7.4 UI similarity
The private chat UI is Telegram-style. Store assets, app name and icon use only Safe Blog branding.
Avoid Telegram logos/names in marketing materials to prevent impersonation/IP complaints.

### 7.5 Testing requirement for new personal developer accounts
New personal Play Console accounts must run closed testing with **12 testers opted in for 14
consecutive days** (current rule at time of writing — check Play Console → Dashboard for the exact
requirement) before applying for production access. Start early and ensure testers actually install
and keep the app installed.

---

## 8. Demo account test checklist before submitting

- [x] Register `safeblog_reviewer` on production backend; set Blog PIN `1357` and Safe PIN `2580` (done 2026-12-17, both PINs verified via `/api/auth/verify-pin`)
- [ ] Verify Safe PIN opens chat/calls; Blog PIN opens blog/journal; both work from a fresh install
- [ ] Google Sign-In works on a build installed from the Play internal testing track (Play App Signing SHA-1 added)
- [ ] Send text, photo, voice note, GIF; make a short voice call (background it → ongoing notification → end)
- [ ] Report abuse from chat menu and from Help; confirm report saved in MongoDB (`AbuseReport` collection, default collection name `abusereports`)
- [ ] Block/unblock a user works; blocked user cannot message
- [ ] Settings → Privacy and Security → Delete my account → Delete account now works with Safe PIN and returns to welcome screen
- [ ] Help → Privacy Policy → Open Full Policy loads the hosted page; Help → Terms of Use opens `/terms`
- [ ] App has no crash on cold start, rotation, background/foreground and notification tap
