import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { config } from './config.js';

const clean = (v) => String(v).replace(/[\r\n]/g, '');

// One rclone "drive" remote with a valid initial access token + refresh token for unattended renewal.
function remoteBlock(name, r, extra = []) {
  const token = JSON.stringify({
    access_token: r.accessToken || '',
    token_type: 'Bearer',
    refresh_token: r.refreshToken,
    expiry: r.expiry || '2000-01-01T00:00:00Z',
  });
  const lines = [
    `[${name}]`,
    'type = drive',
    `client_id = ${clean(config.google.clientId)}`,
    `client_secret = ${clean(config.google.clientSecret)}`,
    'scope = drive',
    `token = ${token}`,
  ];
  if (r.driveId) lines.push(`team_drive = ${clean(r.driveId)}`);
  // "root" = My Drive root; a shared drive's root is addressed by team_drive alone
  if (r.folderId && r.folderId !== 'root' && r.folderId !== r.driveId) {
    lines.push(`root_folder_id = ${clean(r.folderId)}`);
  }
  return [...lines, ...extra].join('\n');
}

// Writes a private (0600) temp config holding the tokens. The caller must delete it afterwards.
export function writeConfigFile(transferId, src, dst, { convertGoogleDocs }) {
  fs.mkdirSync(config.rclone.tmpDir, { recursive: true, mode: 0o700 });
  const file = path.join(config.rclone.tmpDir, `rclone-${transferId}-${crypto.randomBytes(6).toString('hex')}.conf`);
  const content =
    [
      remoteBlock('src', src),
      // Re-import exported Office files as native Google Docs/Sheets/Slides on the destination
      remoteBlock('dst', dst, convertGoogleDocs ? ['import_formats = docx,xlsx,pptx'] : []),
    ].join('\n\n') + '\n';
  fs.writeFileSync(file, content, { mode: 0o600 });
  return file;
}

export const safeFolderName = (name) => String(name).replace(/[/\\]/g, '_').trim() || 'Migrated';

// rclone --bwlimit expects Bytes/s (M = MiB/s, k = KiB/s); convert user Mbps (megabits/sec) -> Bytes/s.
export function mbpsToBwLimit(mbps) {
  const n = Number(mbps);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n >= 1) return `${(n / 8).toFixed(2)}M`;
  return `${Math.max(1, Math.round(n * 125))}k`;
}

export function buildArgs({ cfgFile, subPath, options }) {
  const transfers = Math.max(1, Math.min(20, Number(options.threads) || config.rclone.transfers));
  const args = [
    'copy',
    'src:',
    `dst:${subPath}`,
    '--config', cfgFile,
    '--use-json-log',
    '--stats', '2s',
    '--stats-log-level', 'NOTICE',
    '--transfers', String(transfers),
    '--checkers', String(config.rclone.checkers),
    '--drive-chunk-size', config.rclone.chunkSize,
    '--drive-stop-on-upload-limit', // Google's 750 GB/day limit: stop instead of retrying for hours
    '--drive-stop-on-download-limit',
    '--create-empty-src-dirs',
    '--retries', '3',
    '--low-level-retries', '10',
  ];
  if (options.duplicateMode === 'skip') args.push('--ignore-existing');
  const bw = mbpsToBwLimit(options.maxSpeedMbps);
  if (bw) args.push('--bwlimit', bw);
  return args;
}

export function rcloneVersion() {
  return new Promise((resolve, reject) => {
    execFile(config.rclone.bin, ['version'], (err, stdout) => {
      if (err) return reject(err);
      resolve(stdout.split('\n')[0]);
    });
  });
}
