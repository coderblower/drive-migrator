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
  const { transfer: t, logs } = data;
  const pct = t.status === 'completed' ? 100 : percent(t.bytesDone, t.bytesTotal);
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
            <span className="text-slate-500">{formatBytes(t.bytesDone)} of {formatBytes(t.bytesTotal)}</span>
          </div>
          <ProgressBar done={t.bytesDone} total={t.bytesTotal} status={t.status} />
          {t.status === 'running' && (
            <p className="mt-1 text-xs text-slate-400">The total grows while Google Drive is still being scanned.</p>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="Files" value={`${t.filesDone} / ${t.filesTotal}`} />
          <Stat label="Speed" value={t.status === 'running' ? `${formatBytes(t.speed)}/s` : '-'} />
          <Stat label="ETA" value={t.status === 'running' ? formatEta(t.etaSeconds) : '-'} />
          <Stat label="Errors" value={t.errorsCount} />
        </div>

        <div className="grid grid-cols-1 gap-1 text-xs text-slate-500 sm:grid-cols-3">
          <span>Created: {formatDate(t.createdAt)}</span>
          <span>Started: {formatDate(t.startedAt)}</span>
          <span>Finished: {formatDate(t.finishedAt)}</span>
        </div>

        {t.status === 'failed' && t.lastError && (
          <div className="rounded-md bg-red-50 p-3 text-sm text-red-700">{t.lastError}</div>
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
          {(t.status === 'failed' || t.status === 'cancelled') && (
            <button className="btn-primary" disabled={acting} onClick={() => act('retry')}>Retry failed files</button>
          )}
          {finished && (
            <button className="btn-secondary ml-auto" onClick={remove}>Delete record</button>
          )}
        </div>
      </div>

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
