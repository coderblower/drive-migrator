# Drive Migrator

Google Drive → Google Drive migration web app. Connect two Google accounts through OAuth, pick a source folder and a destination folder, click **Start transfer**, and a worker on your VPS copies everything with `rclone`. See [PLAN.md](PLAN.md) for the architecture and plan.

```
backend/    Express API + BullMQ worker (Node.js 20+)
frontend/   React + Vite + Tailwind dashboard
deploy/     nginx.conf, pm2 ecosystem file
docker-compose.yml   MySQL + Redis for local dev
```

## 1. Google Cloud setup (once)

1. Go to <https://console.cloud.google.com/> → create a project.
2. **APIs & Services → Library** → enable **Google Drive API**.
3. **OAuth consent screen**: choose *External*, fill in the app name and your email, add the scope `.../auth/drive`.
   - While the app is in **Testing**, add every Google account you will connect as a *test user*, **but refresh tokens expire after 7 days**. For long-term use, publish the app (**In production**). Without Google verification it works for up to 100 users and shows an "unverified app" warning.
4. **Credentials → Create credentials → OAuth client ID → Web application**.
   - Authorized redirect URI: `{PUBLIC_URL}/api/oauth/google/callback`
     - dev: `http://localhost:5173/api/oauth/google/callback`
     - prod: `https://drive.example.com/api/oauth/google/callback`
5. Copy the client ID and secret into `backend/.env`.

## 2. Run locally

Requirements: Node.js 20+, Docker (for MySQL/Redis), and [rclone](https://rclone.org/install/) (`curl https://rclone.org/install.sh | sudo bash`).

```bash
docker compose up -d                      # MySQL + Redis

cd backend
cp .env.example .env                      # fill JWT_SECRET, ENCRYPTION_KEY, GOOGLE_*
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # run twice: JWT_SECRET, ENCRYPTION_KEY
npm install
npm run migrate                           # create tables
npm run dev                               # API on :4000
npm run dev:worker                        # second terminal: transfer worker

cd ../frontend
npm install
npm run dev                               # http://localhost:5173
```

Open <http://localhost:5173>, register (the first user becomes admin), go to **Accounts**, connect your source and destination Google accounts, then use **New transfer**.

## 3. Deploy on an Ubuntu VPS

```bash
# packages
sudo apt update && sudo apt install -y nginx mysql-server redis-server certbot python3-certbot-nginx
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt install -y nodejs
curl https://rclone.org/install.sh | sudo bash
sudo npm i -g pm2

# database
sudo mysql -e "CREATE DATABASE drive_migrator CHARACTER SET utf8mb4; \
  CREATE USER 'dm'@'localhost' IDENTIFIED BY 'STRONG_PASSWORD'; \
  GRANT ALL ON drive_migrator.* TO 'dm'@'localhost';"

# app
sudo mkdir -p /var/www/drive-migrator && sudo chown $USER /var/www/drive-migrator
# copy this project to /var/www/drive-migrator, then:
cd /var/www/drive-migrator/backend
cp .env.example .env && nano .env         # PUBLIC_URL=https://drive.example.com, DB_*, GOOGLE_*, secrets
npm ci --omit=dev && npm run migrate
cd ../frontend && npm ci && npm run build

# processes
cd .. && pm2 start deploy/ecosystem.config.cjs && pm2 save && pm2 startup

# nginx + https
sudo cp deploy/nginx.conf /etc/nginx/sites-available/drive-migrator   # edit server_name
sudo ln -s /etc/nginx/sites-available/drive-migrator /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d drive.example.com
```

After you have created your own account, set `ALLOW_REGISTRATION=false` in `backend/.env` and run `pm2 restart dm-api` if only you should use the site.

## 4. How it behaves

- **Copy, never move.** The source is only read. Nothing is deleted.
- **Resume-safe.** Pause, cancel, a worker restart or a failure can all be continued with *Resume* / *Retry*; rclone skips files that already exist at the destination.
- **Duplicate handling:** *skip existing* (default) or *replace if different*.
- **Google Docs/Sheets/Slides** are exported as .docx/.xlsx/.pptx. Tick *Convert to Google formats* to re-import them as native Google files (this also converts your real Office files).
- **Shared drives** and *Shared with me* folders can be used as source or destination.
- **Limits:** Google allows ~750 GB of uploads per account per day. When hit, the transfer fails with a clear error; press *Retry* after 24 hours.
- Each running transfer uses roughly `RCLONE_TRANSFERS x RCLONE_CHUNK_SIZE` of RAM (default 4 x 64 MB), multiplied by `WORKER_CONCURRENCY`.

## 5. Security notes

- Google refresh tokens are stored AES-256-GCM encrypted (`ENCRYPTION_KEY`). Back the key up; if it is lost, reconnect the accounts.
- Tokens are only written to a temporary `0600` rclone config while a transfer runs, then deleted.
- Sessions are httpOnly, SameSite=Lax cookies (secure when `PUBLIC_URL` is https). Login and register are rate limited.
- Keep MySQL and Redis bound to localhost and only open ports 22, 80 and 443.

## 6. Tested vs. not tested

Verified when this project was generated: all backend files pass syntax checks, token encryption round-trips, the rclone config and arguments render correctly, the Google OAuth URL builds, and the frontend production build succeeds.

**Not run end-to-end:** MySQL, Redis, real Google OAuth and an actual `rclone` copy were not available in the build environment. Do a first test with a small folder and two test accounts before migrating real data.
