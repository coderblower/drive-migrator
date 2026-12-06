# Drive Migrator — Implementation Plan

Google Drive → Google Drive migration web app. User দুটি Google account OAuth দিয়ে connect করে, folder select করে, **Start transfer** চাপলে VPS-এর worker `rclone` দিয়ে copy শুরু করে।

> Status: নিচের Phase 1–7 এর সব কাজ এই repo-তে code করা আছে। Phase 8 (production hardening) আপনার deploy-এর সময় করতে হবে।

---

## 1. Architecture

```
 Browser (React + Tailwind)
        │  HTTPS (cookie session)
        ▼
 Nginx ──► /            → frontend/dist (static)
        └► /api/*       → Node.js API (Express, :4000)
                              │
              ┌───────────────┼────────────────┐
              ▼               ▼                ▼
           MySQL           Redis          Google APIs
     (users, accounts,   (BullMQ queue,   (OAuth 2.0,
      transfers, logs)   pause/cancel     Drive API v3 —
                          pub/sub)        folder browsing)
                              │
                              ▼
                     Worker (Node.js, BullMQ)
                              │  spawn
                              ▼
                     rclone copy  src: → dst:
              (Source Drive ⇄ VPS ⇄ Destination Drive)
```

**Cross-account copy কেন VPS দিয়ে?** দুটি আলাদা Google account-এর মধ্যে `files.copy` সাধারণত কাজ করে না। তাই rclone Source থেকে stream করে Destination-এ upload করে। ডাটা VPS-এর ভেতর দিয়ে যায়, তাই VPS-এর network speed-ই transfer speed।

## 2. Tech stack

| Layer | Technology |
|---|---|
| Frontend | React 18 + Vite + Tailwind CSS |
| API | Node.js 20+, Express 5 |
| Auth (app) | Email/password (bcrypt) + httpOnly JWT cookie |
| Auth (Google) | OAuth 2.0 (offline access, refresh token) |
| Folder browser | Google Drive API v3 (`@googleapis/drive`) |
| Transfer engine | rclone (`copy`, JSON log) |
| Queue | Redis + BullMQ |
| Database | MySQL 8 |
| Deploy | Ubuntu VPS, Nginx, pm2 |

## 3. Database

| Table | কাজ |
|---|---|
| `users` | App user (প্রথম user = admin) |
| `google_accounts` | Connected Google account; **refresh token AES-256-GCM দিয়ে encrypted** |
| `transfers` | Job: source/destination, options (JSON), status, progress, speed, ETA, error count |
| `transfer_logs` | প্রতি transfer-এর file-level error (max 500 per run) |

Transfer status: `queued → running → completed | failed | cancelled`, এবং `running ⇄ paused`.

## 4. API

| Method | Path | কাজ |
|---|---|---|
| POST | `/api/auth/register`, `/login`, `/logout` | Session |
| GET | `/api/auth/me`, `/api/auth/config` | Current user / registration খোলা কি না |
| GET | `/api/accounts` | Connected Google accounts |
| POST | `/api/accounts/connect-url` | Google OAuth URL তৈরি |
| GET | `/api/oauth/google/callback` | Google redirect এখানে আসে |
| DELETE | `/api/accounts/:id` | Disconnect + Google token revoke |
| GET | `/api/drive/:accountId/shared-drives` | Shared drive list |
| GET | `/api/drive/:accountId/folders?parent=&driveId=` | Folder list (My Drive / Shared with me / Shared drive) |
| POST | `/api/drive/:accountId/folders` | Destination-এ নতুন folder |
| POST | `/api/transfers` | Transfer job তৈরি + queue |
| GET | `/api/transfers`, `/api/transfers/:id` | History / live progress |
| POST | `/api/transfers/:id/pause \| resume \| cancel \| retry` | Control |
| DELETE | `/api/transfers/:id` | Finished record মুছা |

## 5. Transfer কীভাবে চলে

1. API `transfers` row বানায় (`queued`) এবং BullMQ-তে job দেয়।
2. Worker row-টি atomic ভাবে claim করে (`queued → running`)। ফলে duplicate/cancelled job skip হয়।
3. দুই account-এর refresh token decrypt করে **0600 permission-এর temp rclone config** লেখে (শেষে মুছে ফেলে)।
4. `rclone copy src: dst:<folder> --use-json-log --stats 2s` চালায়; stderr-এর JSON line parse করে progress (bytes, files, speed, ETA, errors) প্রতি ~2 সেকেন্ডে DB-তে লেখে।
5. Frontend প্রতি 2 সেকেন্ডে `/api/transfers/:id` poll করে → live progress।
6. **Pause/Cancel:** API Redis channel-এ message দেয় → worker rclone process-কে SIGTERM পাঠায়। **Resume/Retry:** আবার queue-তে যায়; rclone আগে copy হওয়া file skip করে, তাই বাকিটুকু থেকেই চলে।
7. Worker crash/restart হলে `running` transfer আবার `queued` হয়ে queue-তে ফেরে।

## 6. Phase plan

| Phase | কাজ | Status |
|---|---|---|
| 1 | Google OAuth — দুই (বা বেশি) account connect | ✅ done |
| 2 | Source/Destination folder browser (My Drive, Shared with me, Shared drives) | ✅ done |
| 3 | Folder selection + transfer options + summary | ✅ done |
| 4 | VPS transfer worker (BullMQ + rclone) | ✅ done |
| 5 | Live progress dashboard | ✅ done |
| 6 | Pause / Resume / Cancel / Retry, duplicate handling | ✅ done |
| 7 | Multi-user, registration, transfer history | ✅ done |
| 8 | Production hardening (নিচে দেখুন) | ⬜ deploy-এর সময় |

## 7. Security checklist

- ✅ Google password কখনো নেওয়া হয় না — শুধু OAuth।
- ✅ Refresh token DB-তে AES-256-GCM encrypted; token শুধু backend/worker-এ।
- ✅ App session httpOnly + SameSite=Lax cookie; login/register rate-limited।
- ✅ OAuth `state` signed JWT (10 মিনিট expiry)।
- ✅ rclone config temp file 0600, transfer শেষে delete।
- ✅ সব query user_id দিয়ে scoped (একজন অন্যের account/transfer দেখতে পারে না)।
- ⬜ HTTPS চালু করুন (certbot) — না হলে cookie `secure` হবে না।
- ⬜ নিজের জন্য হলে প্রথম account বানিয়ে `ALLOW_REGISTRATION=false` করুন।
- ⬜ `ENCRYPTION_KEY` আলাদা জায়গায় backup রাখুন (হারালে সব account আবার connect করতে হবে)।
- ⬜ MySQL/Redis শুধু `127.0.0.1`-এ bind রাখুন, firewall-এ শুধু 80/443/22 খুলুন।

## 8. Google OAuth — গুরুত্বপূর্ণ

- Scope `https://www.googleapis.com/auth/drive` একটি **restricted scope**।
- **শুধু নিজের/অল্প কয়েকজনের ব্যবহারে:** OAuth consent screen-এ app "Testing" থেকে **"In production"** করুন (verification ছাড়া)। Unverified app-এ ১০০ user limit ও "Google hasn't verified this app" warning আসে। **"Testing" mode-এ refresh token ৭ দিনে expire হয়**, তাই সেটা রাখবেন না।
- **সবার জন্য public করতে চাইলে:** Google OAuth verification + restricted scope-এর security assessment লাগবে (সময় ও খরচ আছে)। এটা আগে থেকে plan-এ রাখুন।

## 8b. Known limitations / পরের ধাপ

- Progress % আনুমানিক: rclone scan চলাকালীন total বাড়তে থাকে; pause/resume-এ আগের run-এর bytes যোগ করা হয়।
- Google-এর **750 GB/day upload limit** (প্রতি destination account)। Limit লাগলে rclone থেমে যায় (`--drive-stop-on-upload-limit`) এবং transfer `failed` হয়; ২৪ ঘণ্টা পরে **Retry** দিন।
- Google Docs/Sheets/Slides Office format-এ export হয় (docx/xlsx/pptx); চাইলে destination-এ আবার Google format-এ convert করার option আছে।
- Live progress এখন polling; চাইলে SSE/WebSocket-এ upgrade করা যায়।
- Source folder-এর ভেতরেই destination বেছে নিলে (একই account) recursion হতে পারে — এড়িয়ে চলুন।
- ভবিষ্যতে: email notification, bandwidth limit, schedule করা transfer, admin panel।
