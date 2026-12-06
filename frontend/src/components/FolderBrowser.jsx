import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';

const ROOT_ITEMS = [
  { id: 'root', name: 'My Drive', driveId: null },
  { id: 'shared-with-me', name: 'Shared with me', driveId: null, virtual: true },
];

/**
 * Modal folder picker for one Google account.
 * Level 0 lists: My Drive, Shared with me, and the account's shared drives.
 * onSelect receives { id, name, driveId, path }.
 */
export default function FolderBrowser({ accountId, accountEmail, title, allowCreate, onSelect, onClose }) {
  const [stack, setStack] = useState([]); // [{ id, name, driveId, virtual? }]
  const [items, setItems] = useState([]);
  const [nextToken, setNextToken] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);

  const current = stack[stack.length - 1] || null;
  const path = stack.map((s) => s.name).join(' / ');

  const load = useCallback(
    async (pageToken) => {
      setLoading(true);
      setError('');
      try {
        if (!current) {
          const d = await api(`/drive/${accountId}/shared-drives`);
          setItems([...ROOT_ITEMS, ...d.drives.map((x) => ({ id: x.id, name: x.name, driveId: x.id }))]);
          setNextToken(null);
        } else {
          const qs = new URLSearchParams({ parent: current.id });
          if (current.driveId) qs.set('driveId', current.driveId);
          if (pageToken) qs.set('pageToken', pageToken);
          const d = await api(`/drive/${accountId}/folders?${qs}`);
          setItems((prev) => (pageToken ? [...prev, ...d.folders] : d.folders));
          setNextToken(d.nextPageToken);
        }
      } catch (e) {
        setError(e.code === 'reauth' ? `${e.message} (Accounts page)` : e.message);
      } finally {
        setLoading(false);
      }
    },
    [accountId, current?.id, current?.driveId],
  );

  useEffect(() => {
    setItems([]);
    load();
  }, [load]);

  const open = (item) => setStack((s) => [...s, item]);
  const pick = (item) =>
    onSelect({
      id: item.id,
      name: item.name,
      driveId: item.driveId || null,
      path: [...stack.map((s) => s.name), item.name].join(' / '),
    });

  async function createFolder(e) {
    e.preventDefault();
    if (!newName.trim() || !current || current.virtual) return;
    setCreating(true);
    setError('');
    try {
      const d = await api(`/drive/${accountId}/folders`, {
        method: 'POST',
        body: { name: newName.trim(), parent: current.id, driveId: current.driveId },
      });
      setItems((prev) => [...prev, d.folder].sort((a, b) => a.name.localeCompare(b.name)));
      setNewName('');
    } catch (err) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  }

  const canSelectCurrent = current && !current.virtual;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div className="flex max-h-[85vh] w-full max-w-xl flex-col rounded-xl bg-white shadow-xl">
        <div className="border-b border-slate-200 p-4">
          <div className="flex items-start justify-between">
            <div>
              <h3 className="font-semibold text-slate-900">{title}</h3>
              <p className="text-xs text-slate-500">{accountEmail}</p>
            </div>
            <button onClick={onClose} className="text-slate-400 hover:text-slate-600" aria-label="Close">
              ✕
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-1 text-sm">
            <button className="text-indigo-600 hover:underline" onClick={() => setStack([])}>
              Drives
            </button>
            {stack.map((s, i) => (
              <span key={`${s.id}-${i}`} className="flex items-center gap-1">
                <span className="text-slate-400">›</span>
                <button
                  className="text-indigo-600 hover:underline"
                  onClick={() => setStack((st) => st.slice(0, i + 1))}
                >
                  {s.name}
                </button>
              </span>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          {error && <div className="m-2 rounded-md bg-red-50 p-3 text-sm text-red-700">{error}</div>}
          {!loading && !error && items.length === 0 && (
            <div className="p-6 text-center text-sm text-slate-500">No folders here.</div>
          )}
          <ul>
            {items.map((item) => (
              <li key={`${item.id}`} className="flex items-center justify-between rounded-md px-3 py-2 hover:bg-slate-50">
                <button
                  className="flex flex-1 items-center gap-2 text-left text-sm text-slate-800"
                  onClick={() => open({ ...item, driveId: item.driveId || current?.driveId || null })}
                >
                  <span>{item.virtual ? '👥' : !current && item.driveId ? '🗄️' : '📁'}</span>
                  <span className="truncate">{item.name}</span>
                </button>
                {!item.virtual && (
                  <button className="btn-secondary !px-2.5 !py-1 text-xs" onClick={() => pick({ ...item, driveId: item.driveId || current?.driveId || null })}>
                    Select
                  </button>
                )}
              </li>
            ))}
          </ul>
          {loading && <div className="p-4 text-center text-sm text-slate-500">Loading...</div>}
          {nextToken && !loading && (
            <div className="p-2 text-center">
              <button className="btn-secondary" onClick={() => load(nextToken)}>Load more</button>
            </div>
          )}
        </div>

        <div className="space-y-3 border-t border-slate-200 p-4">
          {allowCreate && canSelectCurrent && (
            <form onSubmit={createFolder} className="flex gap-2">
              <input
                className="input"
                placeholder="New folder name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
              />
              <button className="btn-secondary whitespace-nowrap" disabled={creating || !newName.trim()}>
                Create folder
              </button>
            </form>
          )}
          <div className="flex items-center justify-between gap-3">
            <span className="truncate text-xs text-slate-500">{canSelectCurrent ? path : 'Open a drive or folder to select it'}</span>
            <div className="flex gap-2">
              <button className="btn-secondary" onClick={onClose}>Cancel</button>
              <button
                className="btn-primary"
                disabled={!canSelectCurrent}
                onClick={() => pick(current)}
              >
                Select this folder
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
