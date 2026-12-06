import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatBytes, formatDate } from '../api.js';
import StatusBadge from '../components/StatusBadge.jsx';
import ProgressBar, { percent } from '../components/ProgressBar.jsx';

export default function Transfers() {
  const [transfers, setTransfers] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let stop = false;
    const load = () =>
      api('/transfers')
        .then((d) => !stop && setTransfers(d.transfers))
        .catch((e) => !stop && setError(e.message));
    load();
    const timer = setInterval(load, 4000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, []);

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
                </div>
              </div>
              <StatusBadge status={t.status} />
            </div>
            <ProgressBar done={t.bytesDone} total={t.bytesTotal} status={t.status} />
            <div className="flex justify-between text-xs text-slate-500">
              <span>
                {formatBytes(t.bytesDone)} / {formatBytes(t.bytesTotal)} · {t.filesDone}/{t.filesTotal} files
              </span>
              <span>{t.status === 'completed' ? '100%' : `${percent(t.bytesDone, t.bytesTotal)}%`}</span>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
