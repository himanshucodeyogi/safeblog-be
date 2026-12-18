# Safe Blog — Google Play Store Submission Kit

Everything needed to upload **Safe Blog** (`com.safeblog.mobile`) to Google Play.
Work through this file top to bottom; each section links to a detail file in this folder.

| File | What it is |
| --- | --- |
| `README.md` | This master checklist (build, signing, backend, Play Console steps) |
| `listing.md` | Copy-paste store listing text, release notes, category & contact details |
| `data_safety.md` | Google Play **Data safety** form answers + third-party data map |
| `declarations.md` | App access, content rating, target audience, permission declarations, policy risk notes |
| `legal/privacy_policy.html` | Offline backup of the hosted Privacy Policy |
| `legal/account_deletion.html` | Offline backup of the hosted Account Deletion page |
| `legal/terms.html` | Offline backup of the hosted Terms of Use |
| `assets/play_icon_512.png` | 512×512 app icon (24-bit PNG, no alpha) |
| `assets/feature_graphic_1024x500.png` | 1024×500 feature graphic (24-bit PNG, no alpha) |
| `assets/screenshots/*.png` | Four 1080×1920 phone screenshots (sanitised demo data) |
| `tools/generate_store_assets.py` | Regenerates icon/feature graphic/screenshots from source images |

---

## 1. What was already implemented in the codebase

### Android release configuration
- `mobile/android/app/build.gradle.kts`
  - Loads signing credentials from `mobile/android/key.properties` (git-ignored) and creates a `release` signing config.
  - Release builds are signed with the **upload key** (falls back to debug key only if `key.properties` is missing — do not ship such builds).
  - R8 code shrinking + resource shrinking enabled with `proguard-rules.pro`.
  - `versionName = 2.5.0`, `versionCode = 1` (from `mobile/pubspec.yaml`, now `version: 2.5.0+1`).
- `mobile/android/app/src/main/AndroidManifest.xml`
  - Removed unneeded storage/media permissions (`READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE`, `READ_MEDIA_IMAGES`, `READ_MEDIA_VISUAL_USER_SELECTED`) and `requestLegacyExternalStorage` — the app uses the Android system Photo Picker / Storage Access Framework (no permission required).
  - App label moved to `@string/app_name` = `Safe Blog`.
  - Kept permissions that are actually used (see `declarations.md` for justifications).
- `mobile/android/key.properties.example` — template for signing config.

### Upload keystore (created locally)
| Item | Value |
| --- | --- |
| Keystore file | `mobile/android/upload-keystore.jks` |
| Alias | `upload` |
| Passwords | stored in `mobile/android/key.properties` (read them from there when backing up) |
| SHA-1 | `EF:52:54:96:78:1D:33:AE:20:9B:83:13:6E:EE:2B:BA:6B:60:B7:D2` |
| SHA-256 | `8C:C3:9B:8D:4A:A2:73:5D:E6:98:73:83:BD:00:BF:30:77:CC:8A:3F:F8:0B:B2:3E:C4:E4:99:24:5E:94:D9:DF` |
| Validity | 10,000 days (until 2054) |

> **BACK UP NOW:** copy `mobile/android/upload-keystore.jks` **and** `mobile/android/key.properties` to
> a password manager / encrypted backup (two separate safe places). Never commit them, never share
> them, and never lose them. If you lose the upload key you must request an upload-key reset from
> Google Play. Enable **Play App Signing** when creating the release (default for new apps).

### Account deletion (Google Play Data deletion policy)
- **In-app:** Safe PIN required →
  `Settings → Privacy and Security → Delete my account → Delete account now`, or
  `Settings → Delete Account` / Settings search.
  Confirmation dialog asks for the Safe PIN, calls `DELETE /api/auth/account`, then wipes all
  local caches/session and returns to the welcome screen.
- **Backend:** `DELETE /api/auth/account` (`controllers/authController.js`, protected by
  `authenticateToken` + `requireMode('SECRET')`) verifies the Safe PIN and calls
  `services/accountDeletionService.deleteAccount()`, which also removes GridFS media and all
  account-owned records.
- **Web page:** `/account-deletion` (alias `/delete-account`) with in-app steps + email fallback.

### Privacy policy & legal pages (server-rendered, no external assets)
Served by the backend (`services/legalPages.js`), registered in both Express (`api/index.js`) and
the Cloudflare Hono app (`api/hono-app.js`):

| Page | URL after deploy |
| --- | --- |
| Privacy Policy | `https://safeblog-be.wearepartnerha.workers.dev/privacy` (alias `/privacy-policy`) |
| Account Deletion | `https://safeblog-be.wearepartnerha.workers.dev/account-deletion` (alias `/delete-account`) |
| Terms of Use | `https://safeblog-be.wearepartnerha.workers.dev/terms` |

The Privacy Policy accurately discloses account data, PIN hashes, messages/media/statuses/calls,
device sessions, FCM token, Google Sign-In, Cloudinary, Giphy/Tenor, NVIDIA NIM, MongoDB/Cloudflare/
Vercel/Firebase hosting, no ads/data sale, and the **fact that messages are not end-to-end
encrypted**. The in-app Help → Privacy Policy dialog now has an **Open Full Policy** button that
opens the hosted URL.

### In-app abuse reporting (Google Play UGC policy)
- Chat menu (three dots) → **Report abuse or content** (prefilled with chat/contact).
- `Settings → Help → Report Abuse or Content` (general report).
- Backend: `POST /api/reports` (`controllers/reportController.js`, model `models/AbuseReport.js`,
  protected by auth, rate-limited 20/hour). Reports are stored in MongoDB for moderator review.
- Block/mute features already existed; Terms + Privacy Policy now mention reporting, moderation
  and report retention.

### Backend deployment status
`api/worker.js` bumps the Durable Object instance name to `safeblog-app-v32` so new routes
(`/api/auth/account`, `/api/reports`, `/privacy`, `/account-deletion`, `/terms`) run on a fresh
instance. The primary node was deployed on 17 Dec 2026 and these URLs now return 200:
`https://safeblog-be.wearepartnerha.workers.dev/privacy`, `/account-deletion`, `/terms`.
The other five pool nodes still need the same deploy (section 3).

---

## 2. Build the release AAB (done — rebuild after any code change)

```powershell
cd "C:\Users\himan\Desktop\blog app\mobile"
flutter analyze
flutter test
flutter build appbundle --release
```

Output: `mobile\build\app\outputs\bundle\release\app-release.aab`
(about 92 MB; Play accepts AAB up to 200 MB base module).

Verified on the current build:
- Signed by `CN=Safe Blog, OU=Mobile, O=Safe Blog` with SHA-1 `EF:52:54:96:...:B7:D2` (upload key).
- Merged manifest: `versionCode=1`, `versionName=2.5.0`, `minSdk=24`, `targetSdk=36`,
  no storage/media permissions, `android:label=@string/app_name`.
- `proguard-rules.pro` keeps Gson/`flutter_local_notifications` classes needed by R8.

> After changing any Dart/Android code or `pubspec.yaml`, run `flutter build appbundle --release`
> again and upload the new AAB with an incremented `versionCode` (`2.5.1+2`, etc.) for every
> subsequent Play release.
>
> R8 minification is enabled for release. Always install the release build on a real device at
> least once (internal testing track) and exercise login, chat, calls, notifications, media
> upload and account deletion. If R8 strips a class needed by reflection, add a `-keep` rule to
> `mobile/android/app/proguard-rules.pro` and rebuild.

---

## 3. Deploy the backend (primary node already deployed)

The primary node (`wearepartnerha`) was deployed with the legal pages, account-deletion and report
routes on 17 Dec 2026. The other 5 nodes in the pool still need the same deploy so all traffic sees
the new routes:

```powershell
cd "C:\Users\himan\Desktop\blog app"
.\deploy-other-nodes.ps1
```

If you change backend routes again, redeploy the primary node too:

```powershell
.\deploy-other-nodes.ps1 wearepartnerha
# Or, if you are already logged in to that account:
npm run cf:deploy
```

> **Durable Object gotcha:** bump `DO_INSTANCE_NAME` in `api/worker.js` (currently
> `safeblog-app-v32`) whenever a deploy adds routes. An already-running DO instance stays pinned
> to the code it was created with, so a plain redeploy can keep serving the old Hono app even
> though the Worker version is new.

Verify from any browser / PowerShell:

```powershell
Invoke-WebRequest "https://safeblog-be.wearepartnerha.workers.dev/privacy" -UseBasicParsing | Select-Object StatusCode
Invoke-WebRequest "https://safeblog-be.wearepartnerha.workers.dev/account-deletion" -UseBasicParsing | Select-Object StatusCode
Invoke-WebRequest "https://safeblog-be.wearepartnerha.workers.dev/terms" -UseBasicParsing | Select-Object StatusCode
```

Expected: `200` and HTML pages.

Also confirm these Cloudflare secrets are set on every node (the deploy script copies call/TURN
secrets from `.env`; check others as needed): `JWT_SECRET`, `MONGODB_URI`, `GOOGLE_CLIENT_ID`,
`FCM_SERVICE_ACCOUNT_JSON` (or existing FCM secret), Cloudinary vars, `GIPHY_API_KEY`/`TENOR_API_KEY`,
`NVIDIA_NIM_API_KEY` (if AI features enabled), `TURN_*` call secrets.

For Vercel deployment (`vercel.json` routes everything to `api/index.js`), the same legal pages and
routes are mirrored in Express — redeploy there too if you still use it.

---

## 4. Google Sign-In & Firebase after Play upload

Google Play replaces your upload key with a **Play App Signing key** when it re-signs your AAB.
Google Sign-In and some Firebase services check the signing certificate SHA-1.

1. In Play Console → your app → **Test and release → Setup → App signing**, copy the
   **App signing key certificate SHA-1** (and SHA-256).
2. **Firebase project `safeblog-39ad9`** (project number `282522352542`, package
   `com.safeblog.mobile`, `mobile/android/app/google-services.json`, web client
   `520071859408-jdc3rnsk76l5edi4og5u1ilq6c5gdtqi...`): add the Play App Signing SHA-1 (and your
   upload-key SHA-1 shown above) to the Android app in **Firebase Console → Project settings → Your
   Android app**. Download the updated `google-services.json` into `mobile/android/app/`. This
   project delivers FCM push notifications.
3. **Google Cloud / OAuth project `659623270261`** — this is the project used for Google Sign-In:
   `mobile/lib/config/api_config.dart` has `googleServerClientId =
   659623270261-c291hnd5u6d8rcjm2c39u9g76pefnbfo.apps.googleusercontent.com`, the backend `.env` /
   `.dev.vars` has the same `GOOGLE_CLIENT_ID`, and it must stay the same after deploy. In
   **Google Cloud Console → APIs & Services → Credentials** under project `659623270261`, create/verify
   an **Android OAuth 2.0 client** with package name `com.safeblog.mobile` and the SHA-1s:
   - Upload key SHA-1: `EF:52:54:96:78:1D:33:AE:20:9B:83:13:6E:EE:2B:BA:6B:60:B7:D2`
   - Play App Signing SHA-1 (from Play Console after enabling App Signing)
   - Your local debug keystore SHA-1 (only if you test Google Sign-In from debug builds)
4. Also add the same Play App Signing SHA-1 to the Android OAuth client of Firebase project
   `safeblog-39ad9` if Google Sign-In/other Google services are configured there; the
   `default_web_client_id` in `res/values/strings.xml` (`520071859408-...`) belongs to that Firebase
   project and is kept for the generated `google-services` resources.
5. Test Google Sign-In and push notifications on a build installed **from a Play internal testing
   track** (not just a local release build) before rolling out to production — this exercises the
   Play App Signing certificate. Rebuild + re-upload the AAB if you replace `google-services.json`.

---

## 5. Play Console — step-by-step

### A. Account & app creation
1. Use a **Google Play Developer account** (one-time $25 fee; verify identity, address and phone as
   requested). Complete any developer verification requirements.
2. **Create app**: name `Safe Blog: Journal & Chat` (or `Safe Blog`), default language English (India),
   app = free, contains ads = **No**.
3. Accept declarations (Play policies, US export laws).
4. Choose category **Lifestyle** (alternative: **Social** — if you pick Social, expect stricter UGC
   review; the in-app report/block tools are ready).
5. App type: **Application**; pricing: **Free**.
6. If this is a new **personal** developer account, Play requires **closed testing with 12 testers
   opted-in for 14 consecutive days** before you can apply for production access (check
   Play Console → Dashboard for the current requirement). Start the closed test as early as possible.

### B. Store listing (Play Console → Grow users → Store presence → Main store listing)
Copy everything from `listing.md`. Upload assets from `playstore/assets/`:
- App icon: `assets/play_icon_512.png` (512×512, 24-bit PNG, no alpha).
- Feature graphic: `assets/feature_graphic_1024x500.png` (1024×500, 24-bit PNG, no alpha).
- Phone screenshots: upload all 4 `assets/screenshots/*.png` (1080×1920, JPEG-quality PNG, RGB,
  min 320 px / max 3840 px, ratio 9:16 ≤ 2:1). They are sanitised real app captures with fictional
  demo content. **Recommended:** also capture 2–4 fresh screenshots from a demo account showing the
  blog/journal screens (write entry, explore feed) — the listing describes a journaling app too.
- Do not use the raw root screenshots (`privatechat*.jpg`, `image*.png`) — they contain a real phone
  number/contact names and are too tall/small for Play.

### C. App content declarations (Play Console → Policy → App content)
Complete every form using `data_safety.md` and `declarations.md`:
- **Privacy policy**: `https://safeblog-be.wearepartnerha.workers.dev/privacy`
- **App access**: select "All functionality is available without special access"? **No** — the app
  requires sign-in and a PIN. Choose "All or some functionality is restricted" and provide demo
  account credentials + instructions from `declarations.md` (create the demo account first!).
- **Ads**: No ads.
- **Content rating**: complete IARC questionnaire (answers in `declarations.md`).
- **Target audience & content**: 13+ (recommended 18+ if you prefer not to target teens; update
  Terms/Privacy if you change this), not designed for families.
- **Data safety**: fill exactly as in `data_safety.md`; account deletion URL
  `https://safeblog-be.wearepartnerha.workers.dev/account-deletion`.
- **Government apps / News / Financial features / Health**: No (unless applicable to you).
- **Advertising ID**: No (no ad SDK in dependencies/manifest).
- **Foreground service permissions**: declare Microphone + Camera types with the justification text
  from `declarations.md`; record the short demo video if Play Console asks.
- **Full-screen intent**: declare calling use with the justification from `declarations.md`.
- **Photo and video permissions**: none requested (system picker) — nothing to declare.
- **Play App Signing**: leave enabled (recommended/default).

### D. Release
1. Play Console → **Test and release → Testing → Internal testing** (or Closed testing for the
   12-tester/14-day requirement): create release → upload
   `mobile/build/app/outputs/bundle/release/app-release.aab` → add release notes from `listing.md`.
2. Add testers (emails) and install via the test link. Verify:
   - Lock screen → Blog PIN opens the public journal, Safe PIN opens the private chat area.
   - Register a new account, Google Sign-In, sending a message, image/video/voice note, call,
     notifications, reporting, blocking, and **Settings → Privacy and Security → Delete account now**.
   - Open Privacy Policy from Help → "Open Full Policy".
3. Fix any crashes/ANRs from **Play Console → Quality → Android vitals**. If you use R8-mapped
   stack traces, upload `mobile/build/app/outputs/mapping/release/mapping.txt` to Play Console
   (App bundle explorer → Deobfuscation file).
4. Run Closed testing for the required period/testers (new personal accounts: 12 testers, 14 days).
5. Apply for **Production** access when eligible → create production release (use the same or a
   higher `versionCode`) → review and roll out (staged rollout recommended).

---

## 6. Policy risk notes (read before submitting)

1. **Honesty about the two interfaces.** The app is a blog/journal app with a PIN-protected private
   chat/calling area. Google Play's **Deceptive Behavior / Misrepresentation** policies prohibit
   disguising app functionality to mislead users or reviewers (for example "calculator-only vault"
   style listings where the real function is hidden). Mitigation:
   - Store listing, title, icon and screenshots must clearly present it as a journal/blog app with a
     private, PIN-protected messaging/calling area. `listing.md` does this.
   - App Access instructions must explain the login/PIN flow so the reviewer can reach all features.
   - Do **not** use phrases like "100% hidden", "invisible app", "nobody can tell", "secret vault",
     "calculator disguise", "unhackable" in the listing, screenshots or promo text.
   - The "disguised"/neutral notifications feature is a user-facing privacy option; describe it
     plainly as "discreet notifications" (as in `listing.md`), not as deception.
   - If you add any "decoy" hiding behavior, make sure the store listing and onboarding clearly
     explain both the journal and private-chat areas to the account owner.
2. **No end-to-end encryption claims.** The backend stores message text/media in MongoDB (not E2E
   encrypted). Never claim "end-to-end encrypted", "zero-knowledge" or "messages never stored" in
   the listing, screenshots or app UI unless you actually implement E2E. The Privacy Policy already
   states messages are not E2E encrypted.
3. **UGC policy.** Chat, statuses, groups and public blog posts are user-generated content. The app
   now provides terms of use (`/terms`), blocking, in-app reporting (chat menu + Help), and account
   deletion. Review reports regularly (`AbuseReport` collection in MongoDB); remove violating content
   and suspend repeat offenders. Recommended: link Terms of Use in the registration/lock screen UI
   and add an in-app moderation/contact response within 24–48h.
4. **Permissions.** Every sensitive permission has a justification in `declarations.md`. Do not add
   storage, SMS, contacts, precise location, `QUERY_ALL_PACKAGES` or ad/analytics SDKs without
   updating the Data Safety form and this kit.
5. **UI similarity.** The private chat interface is Telegram-style. Ensure no Telegram name/logo/
   trademark appears in store assets or app branding (current icon/name is Safe Blog); Play may
   reject apps impersonating other services.
6. **Content rating & audience.** The app allows private chat with other users and public blog
   posts; complete the IARC questionnaire honestly (user interaction and UGC = yes). Do not enroll
   in Designed for Families / Teacher-approved (under-13 audience is not supported).

---

## 7. Quick pre-submission checklist

- [ ] Keystore + `key.properties` backed up in two safe places
- [ ] Backend deployed to all nodes; `/privacy`, `/account-deletion`, `/terms` return 200
- [ ] Final AAB built from current code and signed with upload key (`keytool -printcert -jarfile ...`)
- [ ] Play App Signing SHA-1 added to Firebase + Google Cloud OAuth; Google Sign-In tested from Play internal track
- [ ] Demo account created and tested (Blog PIN + Safe PIN + Google sign-in)
- [ ] Store listing text, icon, feature graphic, ≥2 screenshots uploaded (no personal data in images)
- [ ] Privacy Policy URL, Account Deletion URL, Data safety form, Content rating, App access, Ads=No
- [ ] Foreground service (microphone/camera) and full-screen intent declarations submitted
- [ ] In-app account deletion verified end-to-end on a real device against production backend
- [ ] Closed testing (12 testers / 14 days for new personal accounts) completed, then Production
