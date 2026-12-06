import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import FolderBrowser from '../components/FolderBrowser.jsx';

function DrivePanel({ title, accounts, accountId, onAccount, folder, onBrowse }) {
  const acc = accounts.find((a) => a.id === accountId);
  return (
    <div className="card">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold text-slate-900">{title}</h2>
        {acc && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700">Connected</span>}
      </div>

      <label className="mt-4 block text-xs font-medium text-slate-500">Google account</label>
      <select className="input mt-1" value={accountId || ''} onChange={(e) => onAccount(Number(e.target.value))}>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>{a.email}</option>
        ))}
      </select>
      <Link to="/accounts" className="mt-1 inline-block text-xs text-indigo-600 hover:underline">
        + Connect another account
      </Link>

      <label className="mt-4 block text-xs font-medium text-slate-500">Folder</label>
      <div className="mt-1 min-h-[2.5rem] rounded-md border border-dashed border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-700">
        {folder ? folder.path : <span className="text-slate-400">No folder selected</span>}
      </div>
      <button className="btn-secondary mt-3 w-full" disabled={!acc} onClick={onBrowse}>
        {folder ? 'Change folder' : 'Select folder'}
      </button>
    </div>
  );
}

export default function NewTransfer() {
  const navigate = useNavigate();
  const [accounts, setAccounts] = useState(null);
  const [src, setSrc] = useState({ accountId: null, folder: null });
  const [dst, setDst] = useState({ accountId: null, folder: null });
  const [browsing, setBrowsing] = useState(null); // 'src' | 'dst'
  const [options, setOptions] = useState({ createSubfolder: true, duplicateMode: 'skip', convertGoogleDocs: false });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api('/accounts')
      .then((d) => {
        setAccounts(d.accounts);
        const first = d.accounts[0]?.id || null;
        const second = d.accounts[1]?.id || first;
        setSrc((s) => ({ ...s, accountId: first }));
        setDst((s) => ({ ...s, accountId: second }));
      })
      .catch((e) => setError(e.message));
  }, []);

  if (!accounts) return <div className="text-slate-500">{error || 'Loading...'}</div>;

  if (accounts.length === 0) {
    return (
      <div className="card mx-auto max-w-lg text-center">
        <h1 className="text-lg font-semibold">Connect your Google accounts first</h1>
        <p className="mt-2 text-sm text-slate-500">
          Authorize the source and destination Drives, then come back to pick folders and start the transfer.
        </p>
        <Link to="/accounts" className="btn-primary mt-4">Go to Accounts</Link>
      </div>
    );
  }

  const emailOf = (id) => accounts.find((a) => a.id === id)?.email;
  const ready = src.accountId && dst.accountId && src.folder && dst.folder;

  async function start() {
    setBusy(true);
    setError('');
    try {
      const d = await api('/transfers', {
        method: 'POST',
        body: {
          sourceAccountId: src.accountId,
          sourceFolder: src.folder,
          destAccountId: dst.accountId,
          destFolder: dst.folder,
          options,
        },
      });
      navigate(`/transfers/${d.transfer.id}`);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  const browsingState = browsing === 'src' ? src : dst;
  const setBrowsingState = browsing === 'src' ? setSrc : setDst;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">New transfer</h1>
        <p className="text-sm text-slate-500">Pick a folder in the source Drive and where it should land in the destination Drive.</p>
      </div>

      {error && <div className="rounded-md bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      <div className="grid gap-4 md:grid-cols-2">
        <DrivePanel
          title="Source Drive"
          accounts={accounts}
          accountId={src.accountId}
          onAccount={(id) => setSrc({ accountId: id, folder: null })}
          folder={src.folder}
          onBrowse={() => setBrowsing('src')}
        />
        <DrivePanel
          title="Destination Drive"
          accounts={accounts}
          accountId={dst.accountId}
          onAccount={(id) => setDst({ accountId: id, folder: null })}
          folder={dst.folder}
          onBrowse={() => setBrowsing('dst')}
        />
      </div>

      <div className="card space-y-4">
        <h2 className="font-semibold text-slate-900">Transfer summary</h2>
        <div className="grid gap-2 text-sm md:grid-cols-[1fr_auto_1fr] md:items-center">
          <div className="rounded-md bg-slate-50 p-3">
            <div className="text-xs text-slate-500">Selected folder</div>
            <div className="font-medium">{src.folder ? src.folder.path : '-'}</div>
            <div className="text-xs text-slate-500">{emailOf(src.accountId)}</div>
          </div>
          <div className="text-center text-xl text-slate-400">→</div>
          <div className="rounded-md bg-slate-50 p-3">
            <div className="text-xs text-slate-500">Destination</div>
            <div className="font-medium">{dst.folder ? dst.folder.path : '-'}</div>
            <div className="text-xs text-slate-500">{emailOf(dst.accountId)}</div>
          </div>
        </div>

        <div className="space-y-3 border-t border-slate-100 pt-4 text-sm">
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={options.createSubfolder}
              onChange={(e) => setOptions((o) => ({ ...o, createSubfolder: e.target.checked }))}
            />
            <span>
              Create a subfolder named after the source folder
              <span className="block text-xs text-slate-500">Off = copy the contents straight into the destination folder.</span>
            </span>
          </label>

          <label className="block">
            <span className="text-xs font-medium text-slate-500">If a file already exists at the destination</span>
            <select
              className="input mt-1 max-w-sm"
              value={options.duplicateMode}
              onChange={(e) => setOptions((o) => ({ ...o, duplicateMode: e.target.value }))}
            >
              <option value="skip">Skip it (fastest, safe to resume)</option>
              <option value="update">Replace it if the source file differs</option>
            </select>
          </label>

          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={options.convertGoogleDocs}
              onChange={(e) => setOptions((o) => ({ ...o, convertGoogleDocs: e.target.checked }))}
            />
            <span>
              Convert Word/Excel/PowerPoint files to Google Docs/Sheets/Slides at the destination
              <span className="block text-xs text-slate-500">
                Google Docs are always exported as Office files. This option also converts your real .docx/.xlsx/.pptx files.
              </span>
            </span>
          </label>
        </div>

        <button className="btn-primary w-full sm:w-auto" disabled={!ready || busy} onClick={start}>
          {busy ? 'Starting...' : 'Start transfer'}
        </button>
      </div>

      {browsing && (
        <FolderBrowser
          accountId={browsingState.accountId}
          accountEmail={emailOf(browsingState.accountId)}
          title={browsing === 'src' ? 'Select source folder' : 'Select destination folder'}
          allowCreate={browsing === 'dst'}
          onClose={() => setBrowsing(null)}
          onSelect={(folder) => {
            setBrowsingState((s) => ({ ...s, folder }));
            setBrowsing(null);
          }}
        />
      )}
    </div>
  );
}
