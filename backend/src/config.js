import 'dotenv/config';

function required(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`Missing required environment variable: ${name} (see backend/.env.example)`);
    process.exit(1);
  }
  return value;
}

const encryptionKey = Buffer.from(required('ENCRYPTION_KEY'), 'hex');
if (encryptionKey.length !== 32) {
  console.error('ENCRYPTION_KEY must be exactly 64 hex characters (32 bytes).');
  process.exit(1);
}

const publicUrl = (process.env.PUBLIC_URL || 'http://localhost:5173').replace(/\/+$/, '');

export const config = {
  port: Number(process.env.PORT || 4000),
  publicUrl,
  cookieSecure: publicUrl.startsWith('https://'),
  allowRegistration: (process.env.ALLOW_REGISTRATION ?? 'true') === 'true',
  jwtSecret: required('JWT_SECRET'),
  encryptionKey,
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'dm',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'drive_migrator',
  },
  redisUrl: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
  },
  rclone: {
    bin: process.env.RCLONE_BIN || 'rclone',
    tmpDir: process.env.RCLONE_TMP_DIR || '/tmp/drive-migrator',
    transfers: Number(process.env.RCLONE_TRANSFERS || 4),
    checkers: Number(process.env.RCLONE_CHECKERS || 8),
    chunkSize: process.env.RCLONE_CHUNK_SIZE || '64M',
  },
  workerConcurrency: Number(process.env.WORKER_CONCURRENCY || 2),
};
