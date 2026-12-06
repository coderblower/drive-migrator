export function percent(done, total) {
  if (!total) return 0;
  return Math.min(100, Math.round((done / total) * 100));
}

export default function ProgressBar({ done, total, status, partial = false }) {
  const pct = status === 'completed' && !partial ? 100 : percent(done, total);
  const color =
    status === 'failed' ? 'bg-red-500' : status === 'completed' && partial ? 'bg-amber-400' : status === 'completed' ? 'bg-emerald-500' : status === 'paused' ? 'bg-amber-400' : 'bg-indigo-600';
  return (
    <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
      <div className={`h-full rounded-full transition-all duration-500 ${color}`} style={{ width: `${pct}%` }} />
    </div>
  );
}
