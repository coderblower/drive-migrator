import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { Worker } from 'bullmq';
import { config } from './config.js';
import { q, parseJson, pool } from './db.js';
import { decrypt } from './crypto.js';
import { freshAccessToken } from './google.js';
import { runPhotosTransfer } from './photosWorker.js';
import { newRedis, QUEUE_NAME, CONTROL_CHANNEL, enqueueTransfer, transferQueue, setLiveStatus, clearLiveStatus } from './queue.js';
import { writeConfigFile, buildArgs, safeFolderName, rcloneVersion } from './rclone.js';

// transferId -> { child, action }  (action: 'pause' | 'cancel' | 'requeue' | null)
const running = new Map();
const MAX_LOGS_PER_RUN = 500;

async function setFinal(id, status, lastError = null) {
  const finished = ['completed', 'failed', 'cancelled'].includes(status);
  await q(
    `UPDATE transfers
        SET status=?, speed=0, eta_seconds=NULL, last_error=COALESCE(?, last_error),
            finished_at=${finished ? 'NOW()' : 'NULL'}
      WHERE id=?`,
    [status, lastError, id],
  );
}

async function processTransfer(id) {
  // Atomically claim: only a 'queued' transfer may start (cancelled/paused/duplicate jobs are skipped)
  const claim = await q(
    `UPDATE transfers
        SET status='running', started_at=COALESCE(started_at, NOW()), finished_at=NULL,
            last_error=NULL, speed=0, eta_seconds=NULL
      WHERE id=? AND status='queued'`,
    [id],
  );
  if (claim.affectedRows === 0) return;

  const entry = { child: null, action: null };
  running.set(id, entry);
  let cfgFile = null;

  try {
    const [t] = await q(
      `SELECT t.*, sa.refresh_token_enc AS src_token, da.refresh_token_enc AS dst_token
         FROM transfers t
         LEFT JOIN google_accounts sa ON sa.id = t.source_account_id
         LEFT JOIN google_accounts da ON da.id = t.dest_account_id
        WHERE t.id=?`,
      [id],
    );
    if (!t?.src_token || !t?.dst_token) {
      await setFinal(id, 'failed', 'Source or destination Google account was disconnected.');
      return;
    }

    const options = parseJson(t.options);
    // Progress from earlier runs (pause/resume/retry): rclone only counts what is left to copy
    const base = { bytes: Number(t.bytes_done), files: Number(t.files_done) };

    const srcRefresh = decrypt(t.src_token);
    const dstRefresh = decrypt(t.dst_token);

    if (options.sourceType === 'photos') {
      entry.srcRefresh = srcRefresh;
      entry.dstAccount = { refresh_token_enc: t.dst_token };
      await runPhotosTransfer({ id, transfer: t, options, entry, setFinal });
      return;
    }

    const [srcAccess, dstAccess] = await Promise.all([
      freshAccessToken(srcRefresh),
      freshAccessToken(dstRefresh),
    ]);

    cfgFile = writeConfigFile(
      id,
      { refreshToken: srcRefresh, ...srcAccess, folderId: t.source_folder_id, driveId: t.source_drive_id },
      { refreshToken: dstRefresh, ...dstAccess, folderId: t.dest_folder_id, driveId: t.dest_drive_id },
      options,
    );
    const subPath = options.createSubfolder ? safeFolderName(t.source_folder_name) : '';
    const args = buildArgs({ cfgFile, subPath, options });

    let lastStats = null;
    let lastWrite = 0;
    let lastErrorMsg = null;
    let logged = 0;
    let errorLines = 0;

    const writeProgress = async () => {
      if (!lastStats) return;
      const s = lastStats;
      const transferring = Array.isArray(s.transferring) ? s.transferring : [];
      const total = base.files + (s.totalTransfers || 0);
      const done = base.files + (s.transfers || 0);
      const active = transferring.length;
      const failed = Math.max(errorLines, s.errors || 0);
      await Promise.all([
        q(
          `UPDATE transfers
              SET bytes_done=?, bytes_total=?, files_done=?, files_total=?, speed=?, eta_seconds=?, errors_count=?
            WHERE id=? AND status='running'`,
          [
            base.bytes + (s.bytes || 0),
            base.bytes + (s.totalBytes || 0),
            done,
            total,
            s.speed || 0,
            Number.isFinite(s.eta) && s.eta !== null ? Math.round(s.eta) : null,
            failed,
            id,
          ],
        ),
        setLiveStatus(id, {
          threads: transferring.map((tr, i) => ({
            slot: i + 1,
            filename: tr.name,
            bytes: tr.bytes || 0,
            totalBytes: tr.size || 0,
            percent: Number.isFinite(tr.percentage) ? tr.percentage : null,
            speed: tr.speed || 0,
            stage: 'transferring',
          })),
          queue: {
            total,
            done,
            active,
            failed,
            remaining: Math.max(0, total - done - active),
            upcoming: [],
          },
        }),
      ]);
    };

    const onLine = (line) => {
      let j;
      try {
        j = JSON.parse(line);
      } catch {
        return; // not a JSON log line
      }
      if (j.stats) {
        lastStats = j.stats;
        if (Date.now() - lastWrite > 1500) {
          lastWrite = Date.now();
          writeProgress().catch((e) => console.error('progress write failed', e.message));
        }
        return;
      }
      if (j.level === 'error' || j.level === 'critical') {
        const message = `${j.object ? j.object + ': ' : ''}${j.msg || 'unknown error'}`.slice(0, 1000);
        lastErrorMsg = message;
        errorLines += 1;
        if (logged < MAX_LOGS_PER_RUN) {
          logged += 1;
          q('INSERT INTO transfer_logs (transfer_id, level, message) VALUES (?,?,?)', [id, j.level, message]).catch(() => { });
        }
      }
    };

    const result = await new Promise((resolve) => {
      const child = spawn(config.rclone.bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      entry.child = child;
      // pause/cancel arrived before the process existed
      if (entry.action) child.kill('SIGTERM');

      let buf = '';
      child.stderr.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) onLine(line);
        }
      });
      child.on('error', (err) => resolve({ code: -1, spawnError: err.message }));
      child.on('close', (code, signal) => resolve({ code, signal }));
    });

    await writeProgress().catch(() => { });

    if (result.code === 0) {
      await setFinal(id, 'completed');
    } else if (entry.action === 'pause') {
      await setFinal(id, 'paused');
    } else if (entry.action === 'cancel') {
      await setFinal(id, 'cancelled');
    } else if (entry.action === 'requeue') {
      await setFinal(id, 'queued');
      if (entry.requeueNow) await enqueueTransfer(id);
    } else {
      await setFinal(id, 'failed', lastErrorMsg || result.spawnError || `rclone exited with code ${result.code}`);
    }
  } finally {
    running.delete(id);
    await clearLiveStatus(id);
    if (cfgFile) fs.rmSync(cfgFile, { force: true }); // tokens must not stay on disk
  }
}

  function stopTransfer(id, action, { requeueNow = false } = {}) {
    const entry = running.get(id);
    if (!entry) return;
    entry.action = action;
    entry.requeueNow = requeueNow;
    if (entry.abort) entry.abort();
    const child = entry.child;
    if (!child) return;
    child.kill('SIGTERM');
    setTimeout(() => child.exitCode === null && child.kill('SIGKILL'), 15000).unref();
  }

  async function main() {
    try {
      console.log(`Worker starting with ${await rcloneVersion()}`);
    } catch {
      console.error(`rclone not found (RCLONE_BIN=${config.rclone.bin}). Install it: https://rclone.org/install/`);
      process.exit(1);
    }

    // Transfers left 'running' by a crashed worker go back to the queue; then (re)enqueue everything queued.
    // Duplicate jobs are harmless because processTransfer() claims atomically.
    await q("UPDATE transfers SET status='queued' WHERE status='running'");
    const pending = await q("SELECT id FROM transfers WHERE status='queued'");
    for (const { id } of pending) await enqueueTransfer(id);
    if (pending.length) console.log(`Re-enqueued ${pending.length} transfer(s)`);

    const sub = newRedis();
    await sub.subscribe(CONTROL_CHANNEL);
    sub.on('message', (_channel, message) => {
      try {
        const { id, action, maxSpeedMbps, threads } = JSON.parse(message);
        const tid = Number(id);
        if (['pause', 'cancel'].includes(action)) stopTransfer(tid, action);
        if (action === 'reload-speed') {
          const entry = running.get(tid);
          if (entry?.setSpeed) {
            entry.setSpeed(maxSpeedMbps);
          } else if (entry) {
            stopTransfer(tid, 'requeue', { requeueNow: true });
          }
        }
        if (action === 'reload-threads') {
          const entry = running.get(tid);
          if (entry?.setThreads) {
            entry.setThreads(threads);
          } else if (entry) {
            stopTransfer(tid, 'requeue', { requeueNow: true });
          }
        }
      } catch {
        /* ignore malformed control message */
      }
    });

    const worker = new Worker(
      QUEUE_NAME,
      async (job) => {
        const id = Number(job.data.transferId);
        try {
          await processTransfer(id);
        } catch (e) {
          console.error(`Transfer ${id} crashed:`, e);
          await setFinal(id, 'failed', `Internal worker error: ${e.message}`).catch(() => { });
        }
      },
      { connection: newRedis(), concurrency: config.workerConcurrency, lockDuration: 60000 },
    );
    worker.on('error', (e) => console.error('Worker error:', e.message));
    console.log(`Worker ready (concurrency ${config.workerConcurrency})`);

    let shuttingDown = false;
    const shutdown = async () => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log('Shutting down: stopping running transfers and re-queueing them...');
      for (const id of running.keys()) stopTransfer(id, 'requeue');
      const force = setTimeout(() => process.exit(1), 25000);
      force.unref();
      await worker.close();
      await sub.quit();
      await transferQueue.close();
      await pool.end();
      process.exit(0);
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  }

  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
