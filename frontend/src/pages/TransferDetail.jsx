import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, formatBytes, formatDate, formatEta } from '../api.js';
import StatusBadge from '../components/StatusBadge.jsx';
import ProgressBar, { percent } from '../components/ProgressBar.jsx';

function Stat({ label, value }) {
  return (
    <div className="rounded-md bg-slate-50 p-3">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-0.5 text-sm font-semibold text-slate-900">{value}</div>
    </div>
  );
}

export default function TransferDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [acting, setActing] = useState(false);
  const [speedInput, setSpeedInput] = useState('');
  const [editingSpeed, setEditingSpeed] = useState(false);

  async function load() {
    try {
      setData(await api(`/transfers/${id}`));
    } catch (e) {
      setError(e.message);
    }
  }

  // Live progress: poll every 2s
  useEffect(() => {
    load();
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function act(action) {
    setActing(true);
    setError('');
    try {
      await api(`/transfers/${id}/${action}`, { method: 'POST' });
      await load();
    } catch (e) {
      setError(e.message);
    } finally {
      setActing(false);
    }
  }

  async function saveSpeed(e) {
    e.preventDefault();
    setActing(true);
    setError('');
    try {
      const maxSpeedMbps = speedInput === '' ? null : Number(speedInput);
      await api(`/transfers/${id}/speed`, { method: 'PATCH', body: { maxSpeedMbps } });
      setEditingSpeed(false);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setActing(false);
    }
  }

  async function changeThreads(next) {
    const clamped = Math.max(1, Math.min(20, next));
    setActing(true);
    setError('');
    try {
      await api(`/transfers/${id}/threads`, { method: 'PATCH', body: { threads: clamped } });
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setActing(false);
    }
  }

  async function remove() {
    if (!window.confirm('Delete this transfer record? Files already copied stay in the destination.')) return;
    try {
      await api(`/transfers/${id}`, { method: 'DELETE' });
      navigate('/transfers');
    } catch (e) {
      setError(e.message);
    }
  }

  if (!data) return <div className="text-slate-500">{error || 'Loading...'}</div>;
  const { transfer: t, logs, live } = data;
  const isPhotos = t.options.sourceType === 'photos';
  // Photos: total bytes are unknown up front, so progress is measured in files
  const progDone = isPhotos ? t.filesDone : t.bytesDone;
  const progTotal = isPhotos ? t.filesTotal : t.bytesTotal;
  const pct = t.status === 'completed' && !t.retryable ? 100 : percent(progDone, progTotal);
  const finished = ['completed', 'failed', 'cancelled'].includes(t.status);

  return (
    <div className="space-y-6">
      <div>
        <Link to="/transfers" className="text-sm text-indigo-600 hover:underline">← All transfers</Link>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-semibold">Transfer #{t.id}</h1>
          <StatusBadge status={t.status} />
        </div>
      </div>

      {error && <div className="rounded-md bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      <div className="card space-y-4">
        <div className="grid gap-2 text-sm md:grid-cols-[1fr_auto_1fr] md:items-center">
          <div className="rounded-md bg-slate-50 p-3">
            <div className="text-xs text-slate-500">From · {t.sourceEmail}</div>
            <div className="font-medium break-words">{t.sourcePath}</div>
          </div>
          <div className="text-center text-xl text-slate-400">→</div>
          <div className="rounded-md bg-slate-50 p-3">
            <div className="text-xs text-slate-500">To · {t.destEmail}</div>
            <div className="font-medium break-words">{t.destPath}{t.options.createSubfolder ? ` / ${t.sourceName}` : ''}</div>
          </div>
        </div>

        <div>
          <div className="mb-1 flex justify-between text-sm">
            <span className="font-medium">{pct}%</span>
            <span className="text-slate-500">{isPhotos ? `${t.filesDone} of ${t.filesTotal} files · ${formatBytes(t.bytesDone)}` : `${formatBytes(t.bytesDone)} of ${formatBytes(t.bytesTotal)}`}</span>
          </div>
          <ProgressBar done={progDone} total={progTotal} status={t.status} partial={t.retryable && t.status === 'completed'} />
          {t.status === 'running' && (
            <p className="mt-1 text-xs text-slate-400">The total grows while Google Drive is still being scanned.</p>
          )}
        </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
            <Stat label="Files" value={`${t.filesDone} / ${t.filesTotal}`} />
            <Stat
              label="Speed"
              value={t.status === 'running' ? `${formatBytes(t.speed)}/s (${((t.speed * 8) / 1e6).toFixed(1)} Mbps)` : '-'}
            />
            <Stat label="Speed limit" value={t.options.maxSpeedMbps ? `${t.options.maxSpeedMbps} Mbps` : 'Unlimited'} />
            <Stat label="Threads" value={t.options.threads || 4} />
            <Stat label="ETA" value={t.status === 'running' ? formatEta(t.etaSeconds) : '-'} />
            <Stat label="Errors" value={t.errorsCount} />
          </div>

          <div className="grid grid-cols-1 gap-1 text-xs text-slate-500 sm:grid-cols-3">
            <span>Created: {formatDate(t.createdAt)}</span>
            <span>Started: {formatDate(t.startedAt)}</span>
            <span>Finished: {formatDate(t.finishedAt)}</span>
          </div>

          {t.lastError && (t.status === 'failed' || t.retryable) && (
            <div className={`rounded-md p-3 text-sm ${t.status === 'failed' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800'}`}>{t.lastError}</div>
          )}

          <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-4">
            {(t.status === 'running' || t.status === 'queued') && (
              <button className="btn-secondary" disabled={acting} onClick={() => act('pause')}>Pause</button>
            )}
            {t.status === 'paused' && (
              <button className="btn-primary" disabled={acting} onClick={() => act('resume')}>Resume</button>
            )}
            {['running', 'queued', 'paused'].includes(t.status) && (
              <button className="btn-danger" disabled={acting} onClick={() => act('cancel')}>Cancel</button>
            )}
            {t.retryable && (
              <button className="btn-primary" disabled={acting} onClick={() => act('retry')}>Retry failed files</button>
            )}
            <div className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1">
              <span className="text-xs font-medium text-slate-500">Threads</span>
              <button
                type="button"
                className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                disabled={acting || (t.options.threads || 4) <= 1}
                onClick={() => changeThreads((t.options.threads || 4) - 1)}
              >
                −
              </button>
              <span className="min-w-[1.5rem] text-center text-xs font-semibold text-slate-800">
                {t.options.threads || 4}
              </span>
              <button
                type="button"
                className="rounded border border-slate-300 bg-white px-2 py-0.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                disabled={acting || (t.options.threads || 4) >= 20}
                onClick={() => changeThreads((t.options.threads || 4) + 1)}
              >
                +
              </button>
            </div>
            {!finished && !editingSpeed && (
              <button
                className="btn-secondary"
                disabled={acting}
                onClick={() => {
                  setSpeedInput(t.options.maxSpeedMbps ? String(t.options.maxSpeedMbps) : '');
                  setEditingSpeed(true);
                }}
              >
                Set speed limit
              </button>
            )}
            {editingSpeed && (
              <form onSubmit={saveSpeed} className="flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  min="0.1"
                  max="10000"
                  step="0.5"
                  className="input !w-32 !py-1.5 text-sm"
                  placeholder="Unlimited"
                  value={speedInput}
                  onChange={(e) => setSpeedInput(e.target.value)}
                />
                <span className="text-xs text-slate-500">Mbps</span>
                <button type="submit" className="btn-primary !py-1.5 text-xs" disabled={acting}>Apply</button>
                <button type="button" className="btn-secondary !py-1.5 text-xs" onClick={() => setEditingSpeed(false)}>Cancel</button>
              </form>
            )}
            {finished && (
              <button className="btn-secondary ml-auto" onClick={remove}>Delete record</button>
            )}
          </div>
        </div>

        {t.status === 'running' && live && (
          <div className="card space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold text-slate-900">Active threads &amp; Queue</h2>
              {live.queue && (
                <div className="flex flex-wrap gap-2 text-xs">
                  <span className="rounded-full bg-indigo-50 px-2.5 py-1 font-medium text-indigo-700">
                    Running: {live.queue.active}
                  </span>
                  <span className="rounded-full bg-slate-100 px-2.5 py-1 font-medium text-slate-700">
                    In queue: {live.queue.remaining}
                  </span>
                  <span className="rounded-full bg-emerald-50 px-2.5 py-1 font-medium text-emerald-700">
                    Done: {live.queue.done} / {live.queue.total}
                  </span>
                  {live.queue.failed > 0 && (
                    <span className="rounded-full bg-red-50 px-2.5 py-1 font-medium text-red-700">
                      Failed: {live.queue.failed}
                    </span>
                  )}
                </div>
              )}
            </div>

            {live.threads?.length > 0 ? (
              <div className="space-y-2.5">
                {live.threads.map((th) => {
                  const hasTotal = th.totalBytes > 0;
                  const thPct = th.percent !== null && th.percent !== undefined
                    ? th.percent
                    : hasTotal
                      ? Math.min(100, Math.round((th.bytes / th.totalBytes) * 100))
                      : null;
                  return (
                    <div key={th.slot} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="shrink-0 rounded bg-indigo-600 px-1.5 py-0.5 font-semibold text-white">
                            #{th.slot}
                          </span>
                          <span className="truncate font-medium text-slate-800" title={th.filename}>
                            {th.filename}
                          </span>
                          <span className="shrink-0 rounded bg-slate-200 px-1.5 py-0.5 text-[11px] text-slate-600">
                            {th.stage}
                          </span>
                        </div>
                        <div className="shrink-0 font-mono text-slate-600">
                          {formatBytes(th.bytes)}
                          {hasTotal ? ` / ${formatBytes(th.totalBytes)}` : ''}
                          {thPct !== null ? ` (${thPct}%)` : ''}
                          {th.speed > 0 ? ` · ${formatBytes(th.speed)}/s` : ''}
                        </div>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                        {thPct !== null ? (
                          <div
                            className="h-full rounded-full bg-indigo-600 transition-all duration-500"
                            style={{ width: `${thPct}%` }}
                          />
                        ) : (
                          <div className="h-full w-1/3 animate-pulse rounded-full bg-indigo-500" />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-slate-500">Waiting for active threads...</p>
            )}

            {live.queue?.upcoming?.length > 0 && (
              <div className="border-t border-slate-100 pt-3">
                <div className="mb-1.5 text-xs font-medium text-slate-500">
                  Up next in queue ({live.queue.remaining} remaining)
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {live.queue.upcoming.map((name, i) => (
                    <span
                      key={`${name}-${i}`}
                      className="max-w-[220px] truncate rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-600"
                      title={name}
                    >
                      {name}
                    </span>
                  ))}
                  {live.queue.remaining > live.queue.upcoming.length && (
                    <span className="px-1.5 py-0.5 text-[11px] text-slate-400">
                      +{live.queue.remaining - live.queue.upcoming.length} more
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="card">
          <h2 className="font-semibold text-slate-900">Error log</h2>
          {logs.length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">No errors.</p>
          ) : (
            <ul className="mt-3 max-h-72 space-y-1 overflow-y-auto text-xs">
              {logs.map((l) => (
                <li key={l.id} className="rounded bg-slate-50 px-2 py-1.5 font-mono text-slate-700">
                  <span className="text-slate-400">{new Date(l.createdAt).toLocaleTimeString()} </span>
                  {l.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      );
}
