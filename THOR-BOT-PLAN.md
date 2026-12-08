# Thor Bot — Per-User Chat Bot · Design & Feature Plan

> **Naam (final): `Thor Bot`** — har user ka apna personal power-assistant.
> Thor Bot ek **per-user assistant bot** hai jo har account ke Secret Chat interface me
> **default sabse upar** dikhta hai aur us user ke poore account ko automate kar
> sakta hai — messages schedule karna, saare media types bhejna, blog/status post
> karna, aur groups (public + private) me post/moderate karna.

---

## 1. Goal & Scope

| Item | Detail |
|---|---|
| Kaun use karega | Har registered user apne alag **Thor Bot** ke saath |
| Kahan dikhega | Secret Chat ke chat list screen me, hamesha top pe (default) |
| Kaam | Scheduling, media sending, blog/status posting, group posting (public + private), reminders, AI help |
| Platform | Flutter mobile app + existing Express/MongoDB backend (Vercel/Cloudflare) |
| LLM | **NVIDIA NIM API** |
| Media CDN | **Cloudinary** (client-side unsigned upload) |

**Non-goals (abhi):** public bot marketplace, third-party bot installs, multi-bot
per user (future me ho sakta hai).

---

## 2. Naam

**Final: `Thor Bot`** — user ko lagega uska personal "power assistant". Har account
ka apna Thor Bot hoga (neeche architecture dekho).

Alternative (agar kabhi reconsider karna ho): `Saathi`, `Safy`, `Nova`, `Kairo`,
`Rakshak`.

**Rename ka option:** har user apne Thor Bot ka display name badal sake (jaise
Telegram contact rename) — DB me `contactOverrides` already support karta hai.

---

## 3. Architecture — Per-User Bot kaise banega

Current schema me `PrivateChat` sirf 1-on-1 hai aur `Message.senderId` ek real
`User` ko point karta hai. Isliye bot ko ek **real hidden user** banayenge.

### Approach (final): Har account ka apna Thor Bot `User` (Option B)

1. **Har account ke liye ek alag bot `User` doc** create hoga (registration pe ya
   lazily first chat-list open pe).
2. Bot user ke flags: `isBot: true`, `botOwner: <userId>`, `displayName:
   "Thor Bot"` (user chaaho to rename kar sakta hai).
3. Har user ke liye ek `PrivateChat` (user ↔ us user ka apna Thor Bot) jo chat
   list me **pin** rahe.
4. Ye isolation deta hai — per-user history, per-user scheduled jobs, per-user
   AI context, aur koi cross-user leak nahi.

> `senderId` ek real (bot) user hi rahega, to SSE, read receipts, delivery sab
> existing pipeline se waise hi kaam karega. Purana "shared bot" (Option A) discard
> kiya gaya — aapne per-account bot choose kiya hai.

### Default chat list pin

- `PrivateChat.pinnedBy` me bot chat ko add karo, YA ek naya flag `isBotChat: true`.
- `mobile/lib/providers/chat_provider.dart` me list sort karte waqt bot chat ko
  hamesha index 0 pe rakho (`chat_home_screen.dart` me render se pehle).
- Bot ko contacts, search aur "New chat" lists se **hide** karo.

---

## 4. Data Model Changes

### 4.1 `models/User.js`
```js
isBot:          { type: Boolean, default: false, index: true },
botOwner:       { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
botEnabled:     { type: Boolean, default: true },
// Bot setting: scheduled/auto messages kis naam se jaayein
//   false (default) = "Thor Bot" ke naam se
//   true            = user ke apne naam se
botSendAsUser:  { type: Boolean, default: false },
botDisplayName: { type: String, default: 'Thor Bot' }, // user rename kar sakta hai
```
- Bot user ko `email`, `username`, PIN fields se exempt karo (schema validators
  optional banane padenge, ya bot ko separate minimal doc banao).
- **`botSendAsUser` toggle bot chat ke andar** milega (Thor Bot chat ka settings
  icon) — user decide karega ki messages uske naam se jayein ya bot ke naam se.

### 4.2 `models/Message.js`
- `messageType` enum me **`video`** add karo (abhi
  `['text','image','voice','file','system','gif']` hai).
- Naye fields: `videoUrl`, `videoMediaId`, `videoDuration`, `thumbnailUrl`.
- Bot-related: `isBot: Boolean`, `scheduledJobId: ObjectId` (traceability).

### 4.3 New model: `models/ScheduledJob.js`
```js
{
  userId:      ObjectId,   // kis user ke behalf pe
  botChatId:   ObjectId,   // Thor Bot chat
  targetType:  String,     // 'contact' | 'group' | 'status' | 'blog' | 'broadcast'
  targetId:    ObjectId,   // chatId / groupId / statusId
  payload: {
    messageType: String,   // text/image/voice/video/file/gif
    text: String,
    mediaUrl: String,
    fileName: String,
    caption: String,
  },
  sendAt:      Date,       // next run
  repeat:      String,     // 'none' | 'daily' | 'weekly' | 'monthly' | 'cron'
  cronExpr:    String,     // jab repeat = 'cron'
  status:      String,     // 'pending' | 'sent' | 'failed' | 'cancelled'
  attempts:    Number,
  lastError:   String,
  runCount:    Number,
  createdAt / updatedAt
}
```
Indexes: `{ status: 1, sendAt: 1 }`, `{ userId: 1, createdAt: -1 }`.

### 4.4 Group model ✅ (implemented)
Groups alag model nahi hai — **`PrivateChat` ko polymorphic** banaya gaya
(`isGroup: true`), taaki messages, SSE, fan-out, read receipts aur chat list
bina badlav reuse ho. Fields: `groupName`, `groupAvatarUrl`, `groupDescription`,
`groupAdmins`, `groupCreatedBy`, `groupVisibility` (`public|private`),
`groupJoinCode` (unique, sparse) aur `groupSettings`
(`welcomeMessage`, `wordFilter`, `blockLinks`, `onlyAdminsCanPost`, `autoPin`).
- `public` aur `private` dono **invite code/link se hi join** honge. Koi public
  discovery/listing nahi (`services/groupService.js`).
- Moderation outgoing message par lagti hai (word-filter, link block,
  only-admins-can-post) aur scheduler bhi delivery ke waqt re-check karta hai.
- `Message` me `senderName` add kiya (group bubbles label karne ke liye).

---

## 5. Feature Roadmap (Tiers)

### Tier 1 — MVP ✅
- **Scheduled messages** — text / image / voice / video / file / gif, ek-baar ya
  recurring (daily/weekly/monthly), kisi bhi contact ko.
- **Reminders & to-do** — "mujhe 5 baje call ka yaad dila".
- **Message templates / quick replies**.
- **Auto-reply (away / busy)** — user offline ho to bot reply kare.
- **Broadcast** — ek message bahut contacts ko.
- **Natural-language command** — "Rahul ko kal 6 baje photo bhej".

### Tier 2 — Power features
- **Blog / Status auto-post scheduling** ✅ (decoy blog + status ko time pe publish).
- **Group posting + auto-moderation** ✅: **public aur private** dono groups me
  post, welcome message, word-filter (blocked words), link-spam block,
  only-admins-can-post, auto-pin, aur scheduled group posts. Join sirf invite
  link/code se.
- **Delivery & read reports** — kisne kab dekha.
- **Best time to post** — engagement ke hisaab se suggestion.
- **Import / Export** — chat backup + contacts (encrypted).

### Tier 3 — AI features ✅ (NVIDIA NIM, `services/nimService.js`)
- **Smart replies** ✅ — conversation ke hisaab se up to 3 suggestions (composer
  me sparkle button → chips).
- **Chat summarizer** ✅ — "Summarise chat" (chat menu) ya AI tools screen se.
- **Auto-translate** ✅ — AI tools screen me free text + target language.
- **Caption + hashtag generator** ✅ — AI tools screen.
- **AI chat replies** ✅ — bot chat me owner likhe to Thor Bot LLM se jawab de
  (`services/aiReplyService.js`; `botAiEnabled` toggle).
- **Natural-language command parser** ✅ — `/api/chat/ai/command` (structured
  draft deta hai; UI composer confirm karta hai).
- **Voice command** *(pending)* — STT ke bina NIM text path reuse ho jayega.

### Tier 4 — Safe / Privacy theme (product ki USP)
- **Vault auto-lock** ✅ — background auto-lock + configurable grace period
  (Immediately / 30s / 1m / 5m / 15m / 1h) via `main.dart` lifecycle timer;
  phone screen-off aur app-kill hamesha turant lock karte hain.
- **Self-destruct enforcer** ✅ — minute-cron `services/selfDestructService.js`
  expired messages + GridFS media ko permanently erase karta hai aur chat
  preview update karta hai.
- **Panic-wipe scheduler** ✅ — 3 galat PIN ke baad `pendingWipeAt` arm hota
  hai (configurable 1h–7d); sahi PIN enter karne par cancel; `schedulerService`
  due wipes `services/panicWipeService.js` se run karta hai.
- **Suspicious login / new-device alert** ✅ — `DeviceSession` model +
  `services/deviceSessionService.js`; naye device par Thor Bot alert bhejta
  hai; Devices screen se session revoke.
- **Ghost mode** ✅ — server-backed `ghostMode`; presence heartbeat/SSE ghost
  user ko kabhi online nahi dikhata, auto-reply phir bhi chalta hai.

---

## 6. Scheduler Design (sabse critical part)

Serverless (Vercel) me persistent cron nahi chalta. Cloudflare use karo:

- **Cloudflare Cron Triggers** — har minute/minimum interval pe `/api/jobs/run-due`
  (ya ek Worker) ko trigger kare.
- **Cloudflare Queues** — per-job delayed delivery ke liye (retry + backoff).
- **Alternatively Durable Objects** — exact-time scheduling ke liye.

**Flow:**
```
User save karta hai scheduled job
   → POST /api/jobs  (status: pending, sendAt set)
Cron (1 min) → /api/jobs/run-due
   → ScheduledJob.find({ status:'pending', sendAt: { $lte: now } })
   → har job ke liye hear senderId decide hoga:
      ─ bot.botSendAsUser == true  → senderId = user  (user bhejta dikhe)
      ─ bot.botSendAsUser == false → senderId = bot   (Thor Bot bhejta dikhe, default)
   → SSE broadcast → mobile ko real-time mil jaye
   → status='sent', repeat ho to next sendAt compute
Retry: fail hone pe attempts++ (max 3), phir 'failed' + lastError
```

**Idempotency:** `clientMessageId` already unique index hai — use karo taaki
double-run ho to duplicate na bane.

**Media (Cloudinary):** jab user schedule banata hai, media **usi waqt** mobile se
Cloudinary pe upload ho jaata hai (existing `cloudinary_service.dart` unsigned
preset path). `ScheduledJob.payload` me sirf `secureUrl`/`publicId` store hoga —
cron runner ko sirf URL bhejna hai, koi bhaari file handle nahi karni. Ye
Cloudflare Worker ke 128 MB memory ceiling ke andar rehta hai aur Mongo/GridFS
bhi clean rehta hai.

---

## 7. API Endpoints (proposed)

```
GET    /api/bot/me                     → bot profile + settings
PATCH  /api/bot/me                     → rename / enable-disable / send-as-user toggle

POST   /api/jobs                       → naya scheduled job banao
GET    /api/jobs                       → user ke jobs list
GET    /api/jobs/:id                   → ek job
PATCH  /api/jobs/:id                   → edit (time/payload)
DELETE /api/jobs/:id                   → cancel
POST   /api/jobs/:id/run-now           → turant bhejo (test)

POST   /api/bot/command                → natural-language command parse
POST   /api/bot/broadcast              → bulk send

GET    /api/jobs/run-due               → cron-triggered internal endpoint (secret)
```
Sab `/api/chat/*` ki tarah `authenticateToken` + `requireMode('SECRET')` ke
peeche rakho.

---

## 8. Mobile (Flutter) Changes

- **Chat list** (`chat_home_screen.dart`): Thor Bot chat hamesha top pe, alag
  accent/avatar, "bot" badge.
- **Bot chat screen**: normal `chat_conversation_screen.dart` reuse, lekin
  input bar me **command hints** ("/schedule", "/remind", "/post").
- **Schedule composer**: naya bottom-sheet — media picker (image/video/voice/
  file), date-time picker, repeat selector, target chooser (contact/group).
- **Bot profile** (`contact_profile_screen.dart` reuse): rename, enable/disable,
  **"Send as: Thor Bot / Me" toggle** (→ `botSendAsUser`), manage jobs list.
- **Local-first**: `chat_local_store.dart` me bot chat ko cache karo taaki
  offline bhi dikhe.

---

## 9. Deployment & Config

- **Cron**: Cloudflare Cron Trigger add karo (`wrangler.toml`), ya Vercel Cron
  (`vercel.json`) agar Cloudflare pe nahi chala rahe.
- **Secrets**:
  - `CRON_SECRET` — `/api/jobs/run-due` protect karne ke liye.
  - **NVIDIA NIM API key** — AI features (smart reply, summarize, translate,
    command parse) ke liye. Base URL: `https://integrate.api.nvidia.com/v1`
    (OpenAI-compatible). **Default model:**
    `nvidia/nemotron-3-ultra-550b-a55b` (env se override ho sake).
  - Cloudinary ke liye `mobile/lib/config/api_config.dart` me `cloudName` +
    (unsigned) `uploadPreset` already hai — backend ko sirf URL chahiye.
- **Heavy media**: **Cloudinary** primary hai (client-side unsigned upload). Bade
  video/audio `Message` me `videoUrl` (+ `thumbnailUrl`) ban kar aayega. GridFS
  legacy fallback rahega.
- **SSE**: bot ke bheje messages `services/sseService.js` se broadcast ho, taaki
  user ko turant dikhe.

---

## 10. Phased Milestones

| Phase | Deliverable | Estimate | Status |
|---|---|---|---|
| P0 | Thor Bot user (per-account) + default chat list entry + bot chat UI + settings | 1–2 din | ✅ **Done** |
| P1 | `ScheduledJob` model + cron runner + send engine | 2–3 din | ✅ **Done** |
| P2 | Schedule composer UI (saare media types incl. video → Cloudinary upload) | 2–3 din | ✅ **Done** |
| P3 | Reminders, templates, auto-reply, broadcast | 2 din | ✅ **Done** |
| P4 | Blog/Status auto-post | 2 din | ✅ **Done** |
| P5 | Group model (public + private) + group posting + moderation | 3–5 din | ✅ **Done** |
| P6 | AI features via NVIDIA NIM (smart reply, summarize, translate, command) | 3–5 din | ✅ **Done** |
| P7 | Privacy features (auto-lock, panic wipe, alerts) | 2–3 din | ✅ **Done** |

---

## 11. Finalized Decisions

1. **Naam:** `Thor Bot`.
2. **Bot ka scope:** har account ka **apna alag** bot `User` doc (isolation).
3. **Sender choice:** bot ke andar hi toggle — `botSendAsUser` (default `false` =
   Thor Bot ke naam se; `true` = user ke naam se, bot chat settings me changeable).
4. **LLM:** **NVIDIA NIM API** (`https://integrate.api.nvidia.com/v1`,
   OpenAI-compatible). Default model: **`nvidia/nemotron-3-ultra-550b-a55b`**.
5. **Groups:** public **aur** private dono; join **sirf invite link** se (koi
   public discovery/listing nahi).
6. **Media:** **Cloudinary** (client-side unsigned upload); cron sirf URL bhejega.

> Sab bade decisions lock ho gaye. Ab koi open question pending nahi — P0 se
> implementation shuru ki ja sakti hai.
