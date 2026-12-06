import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatBytes, formatDate } from '../api.js';
import StatusBadge from '../components/StatusBadge.jsx';
import ProgressBar, { percent } from '../components/ProgressBar.jsx';

export default function Transfers() {
  const [transfers, setTransfers] = useState(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);

  const load = () =>
    api('/transfers')
      .then((d) => setTransfers(d.transfers))
      .catch((e) => setError(e.message));

  useEffect(() => {
    let stop = false;
    const poll = () =>
      api('/transfers')
        .then((d) => !stop && setTransfers(d.transfers))
        .catch((e) => !stop && setError(e.message));
      poll();
      const timer = setInterval(poll, 4000);
      return () => {
        stop = true;
        clearInterval(timer);
      };
    }, []);

  async function act(e, id, action) {
    e.preventDefault();
    e.stopPropagation();
    setBusyId(id);
    setError('');
    try {
      await api(`/transfers/${id}/${action}`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Transfer history</h1>
        <Link to="/" className="btn-primary">New transfer</Link>
      </div>
      {error && <div className="rounded-md bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      <div className="card divide-y divide-slate-100 !p-0">
        {!transfers && <div className="p-5 text-sm text-slate-500">Loading...</div>}
        {transfers?.length === 0 && <div className="p-5 text-sm text-slate-500">No transfers yet.</div>}
        {transfers?.map((t) => (
          <Link key={t.id} to={`/transfers/${t.id}`} className="block space-y-2 p-4 hover:bg-slate-50">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-slate-900">
                  #{t.id} · {t.sourcePath} → {t.destPath}
                </div>
                <div className="truncate text-xs text-slate-500">
                  {t.sourceEmail} → {t.destEmail} · {formatDate(t.createdAt)}
                  {t.options?.maxSpeedMbps ? ` · Max ${t.options.maxSpeedMbps} Mbps` : ''}
                  {t.options?.threads ? ` · ${t.options.threads} threads` : ''}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {(t.status === 'running' || t.status === 'queued') && (
                  <button
                    className="btn-secondary !px-2.5 !py-1 text-xs"
                    disabled={busyId === t.id}
                    onClick={(e) => act(e, t.id, 'pause')}
                  >
                    Pause
                  </button>
                )}
                {t.status === 'paused' && (
                  <button
                    className="btn-primary !px-2.5 !py-1 text-xs"
                    disabled={busyId === t.id}
                    onClick={(e) => act(e, t.id, 'resume')}
                  >
                    Resume
                  </button>
                )}
                {t.retryable && (
                  <button
                    className="btn-primary !px-2.5 !py-1 text-xs"
                    disabled={busyId === t.id}
                    onClick={(e) => act(e, t.id, 'retry')}
                  >
                    Retry
                  </button>
                )}
                <StatusBadge status={t.status} />
              </div>
            </div>
            <ProgressBar
              done={t.options?.sourceType === 'photos' ? t.filesDone : t.bytesDone}
              total={t.options?.sourceType === 'photos' ? t.filesTotal : t.bytesTotal}
              status={t.status}
              partial={t.retryable && t.status === 'completed'}
            />
            <div className="flex justify-between text-xs text-slate-500">
              <span>
                {formatBytes(t.bytesDone)} / {formatBytes(t.bytesTotal)} · {t.filesDone}/{t.filesTotal} files
              </span>
              <span>
                {t.status === 'completed' && !t.retryable
                  ? '100%'
                  : `${t.options?.sourceType === 'photos' ? percent(t.filesDone, t.filesTotal) : percent(t.bytesDone, t.bytesTotal)}%`}
              </span>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
