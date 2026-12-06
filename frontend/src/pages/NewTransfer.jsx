import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import FolderBrowser from '../components/FolderBrowser.jsx';

  function DrivePanel({
    title,
    accounts,
    accountId,
    onAccount,
    folder,
    onBrowse,
    sourceType,
    onSourceType,
    photosState,
    onPickPhotos,
    onCancelPhotos,
    onPhotosFolderName,
  }) {
    const acc = accounts.find((a) => a.id === accountId);
    const isPhotos = sourceType === 'photos';
    return (
      <div className="card">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-slate-900">{title}</h2>
          {acc && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700">Connected</span>}
        </div>

        {onSourceType && (
          <div className="mt-3 grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 text-xs font-medium">
            <button
              type="button"
              className={`rounded-md py-1.5 transition ${!isPhotos ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
              onClick={() => onSourceType('drive')}
            >
              Google Drive
            </button>
            <button
              type="button"
              className={`rounded-md py-1.5 transition ${isPhotos ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
              onClick={() => onSourceType('photos')}
            >
              Google Photos
            </button>
          </div>
        )}

        <label className="mt-4 block text-xs font-medium text-slate-500">Google account</label>
        <select className="input mt-1" value={accountId || ''} onChange={(e) => onAccount(Number(e.target.value))}>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>{a.email}</option>
          ))}
        </select>
        <Link to="/accounts" className="mt-1 inline-block text-xs text-indigo-600 hover:underline">
          + Connect another account
        </Link>

        {isPhotos ? (
          <div className="mt-4 space-y-3">
            {acc && !acc.hasPhotosScope && (
              <div className="rounded-md bg-amber-50 p-2.5 text-xs text-amber-800">
                This account needs Google Photos permission.{' '}
                <Link to="/accounts" className="font-medium underline">Reconnect on Accounts page</Link>.
              </div>
            )}

            {photosState.picking ? (
              <div className="rounded-md border border-indigo-200 bg-indigo-50 p-3 text-xs text-indigo-900 space-y-2">
                <div className="font-medium">Waiting for Google Photos selection...</div>
                <p className="text-indigo-700">
                  Select photos/videos in the Google Photos tab and click <strong>Done</strong>. This updates automatically.
                </p>
                <div className="flex flex-wrap gap-2">
                  <a
                    href={photosState.pickerUri}
                    target="_blank"
                    rel="noreferrer"
                    className="btn-secondary !py-1 !text-xs"
                  >
                    Open Google Photos Picker
                  </a>
                  <button type="button" className="btn-secondary !py-1 !text-xs" onClick={onCancelPhotos}>
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="min-h-[2.5rem] rounded-md border border-dashed border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-700">
                  {photosState.sessionId
                    ? `Selected ${photosState.count} item${photosState.count === 1 ? '' : 's'} from Google Photos`
                    : <span className="text-slate-400">No photos selected</span>}
                </div>
                <button
                  type="button"
                  className="btn-secondary w-full"
                  disabled={!acc || !acc.hasPhotosScope}
                  onClick={onPickPhotos}
                >
                  {photosState.sessionId ? 'Change selected photos' : 'Select from Google Photos'}
                </button>
                <div>
                  <label className="block text-xs font-medium text-slate-500">Backup folder name</label>
                  <input
                    type="text"
                    className="input mt-1"
                    value={photosState.folderName}
                    onChange={(e) => onPhotosFolderName(e.target.value)}
                    placeholder="Google Photos Backup"
                  />
                </div>
              </>
            )}
          </div>
        ) : (
          <>
            <label className="mt-4 block text-xs font-medium text-slate-500">Folder</label>
            <div className="mt-1 min-h-[2.5rem] rounded-md border border-dashed border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-700">
              {folder ? folder.path : <span className="text-slate-400">No folder selected</span>}
            </div>
            <button className="btn-secondary mt-3 w-full" disabled={!acc} onClick={onBrowse}>
              {folder ? 'Change folder' : 'Select folder'}
            </button>
          </>
        )}
      </div>
    );
  }

  export default function NewTransfer() {
    const navigate = useNavigate();
    const [accounts, setAccounts] = useState(null);
    const [sourceType, setSourceType] = useState('drive');
    const [src, setSrc] = useState({ accountId: null, folder: null });
    const [dst, setDst] = useState({ accountId: null, folder: null });
    const [photos, setPhotos] = useState({
      picking: false,
      sessionId: null,
      pickerUri: '',
      count: 0,
      folderName: `Google Photos Backup ${new Date().toISOString().slice(0, 10)}`,
    });
    const [browsing, setBrowsing] = useState(null); // 'src' | 'dst'
    const [options, setOptions] = useState({
      createSubfolder: true,
      duplicateMode: 'skip',
      convertGoogleDocs: false,
      maxSpeedMbps: '',
      threads: 4,
    });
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

    useEffect(() => {
      if (!photos.picking || !photos.sessionId || !src.accountId) return;
      let stop = false;
      const poll = async () => {
        try {
          const d = await api(`/photos/${src.accountId}/sessions/${encodeURIComponent(photos.sessionId)}`);
          if (stop) return;
          if (d.mediaItemsSet) {
            setPhotos((p) => ({ ...p, picking: false, count: d.count }));
          }
        } catch (e) {
          if (!stop) {
            setError(e.message);
            setPhotos((p) => ({ ...p, picking: false }));
          }
        }
      };
      const timer = setInterval(poll, 2500);
      return () => {
        stop = true;
        clearInterval(timer);
      };
    }, [photos.picking, photos.sessionId, src.accountId]);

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
    const srcReady = sourceType === 'photos' ? Boolean(photos.sessionId && photos.count > 0 && !photos.picking) : Boolean(src.folder);
    const ready = src.accountId && dst.accountId && srcReady && dst.folder;

    async function pickPhotos() {
      setError('');
      try {
        const d = await api(`/photos/${src.accountId}/sessions`, { method: 'POST' });
        setPhotos((p) => ({ ...p, picking: true, sessionId: d.sessionId, pickerUri: d.pickerUri, count: 0 }));
        window.open(d.pickerUri, '_blank', 'noopener,noreferrer');
      } catch (e) {
        setError(e.message);
      }
    }

    async function cancelPhotos() {
      if (photos.sessionId && src.accountId) {
        api(`/photos/${src.accountId}/sessions/${encodeURIComponent(photos.sessionId)}`, { method: 'DELETE' }).catch(() => { });
      }
      setPhotos((p) => ({ ...p, picking: false, sessionId: null, pickerUri: '', count: 0 }));
    }

    async function start() {
      setBusy(true);
      setError('');
      try {
        const maxSpeedMbps = options.maxSpeedMbps === '' ? null : Number(options.maxSpeedMbps);
        const d = await api('/transfers', {
          method: 'POST',
          body: {
            sourceType,
            sourceAccountId: src.accountId,
            sourceFolder: sourceType === 'drive' ? src.folder : undefined,
            photosSession: sourceType === 'photos' ? { sessionId: photos.sessionId, folderName: photos.folderName } : undefined,
            destAccountId: dst.accountId,
            destFolder: dst.folder,
            options: { ...options, maxSpeedMbps },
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
            title={sourceType === 'photos' ? 'Source Google Photos' : 'Source Drive'}
            accounts={accounts}
            accountId={src.accountId}
            onAccount={(id) => {
              setSrc({ accountId: id, folder: null });
              setPhotos((p) => ({ ...p, picking: false, sessionId: null, pickerUri: '', count: 0 }));
            }}
            folder={src.folder}
            onBrowse={() => setBrowsing('src')}
            sourceType={sourceType}
            onSourceType={(t) => {
              setSourceType(t);
              setError('');
            }}
            photosState={photos}
            onPickPhotos={pickPhotos}
            onCancelPhotos={cancelPhotos}
            onPhotosFolderName={(folderName) => setPhotos((p) => ({ ...p, folderName }))}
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
              <div className="text-xs text-slate-500">{sourceType === 'photos' ? 'Selected photos' : 'Selected folder'}</div>
              <div className="font-medium">
                {sourceType === 'photos'
                  ? photos.sessionId ? `Google Photos (${photos.count} items)` : '-'
                  : src.folder ? src.folder.path : '-'}
              </div>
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

                  {sourceType === 'drive' && (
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
          )}

            <div>
              <label className="block text-xs font-medium text-slate-500">
                Parallel upload threads (1–20)
              </label>
              <div className="mt-1 flex items-center gap-2">
                <button
                  type="button"
                  className="btn-secondary !px-3 !py-1.5 text-base font-semibold"
                  disabled={options.threads <= 1}
                  onClick={() => setOptions((o) => ({ ...o, threads: Math.max(1, o.threads - 1) }))}
                >
                  −
                </button>
                <span className="min-w-[2.5rem] text-center text-sm font-semibold text-slate-800">
                  {options.threads}
                </span>
                <button
                  type="button"
                  className="btn-secondary !px-3 !py-1.5 text-base font-semibold"
                  disabled={options.threads >= 20}
                  onClick={() => setOptions((o) => ({ ...o, threads: Math.min(20, o.threads + 1) }))}
                >
                  +
                </button>
                <span className="text-xs text-slate-400">files uploaded at once</span>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-500">
                Max transfer speed (Mbps) — leave empty for unlimited
              </label>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  min="0.1"
                  max="10000"
                  step="0.5"
                  className="input max-w-[160px]"
                  placeholder="Unlimited"
                  value={options.maxSpeedMbps}
                  onChange={(e) => setOptions((o) => ({ ...o, maxSpeedMbps: e.target.value }))}
                />
                {[
                  { label: 'Unlimited', val: '' },
                  { label: '10 Mbps', val: '10' },
                  { label: '30 Mbps', val: '30' },
                  { label: '50 Mbps', val: '50' },
                  { label: '100 Mbps', val: '100' },
                ].map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => setOptions((o) => ({ ...o, maxSpeedMbps: p.val }))}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium ${String(options.maxSpeedMbps) === p.val
                        ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                  >
                    {p.label}
                  </button>
                ))}
                {Number(options.maxSpeedMbps) > 0 && (
                  <span className="text-xs text-slate-500">
                    ≈ {(Number(options.maxSpeedMbps) / 8).toFixed(2)} MB/s
                  </span>
                )}
              </div>
            </div>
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
