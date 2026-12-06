import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, formatDate } from '../api.js';

const ERRORS = {
  access_denied: 'You cancelled the Google authorization.',
  invalid_state: 'The connection request expired. Please try again.',
  no_refresh_token: 'Google did not return a refresh token. Remove the app from your Google account permissions and try again.',
  drive_scope_missing: 'Full Google Drive access was not granted. Tick the Drive permission on the consent screen.',
  oauth_failed: 'Could not connect the account. Check the server logs and your Google OAuth settings.',
};

export default function Accounts() {
  const [params, setParams] = useSearchParams();
  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function load() {
    try {
      const d = await api('/accounts');
      setAccounts(d.accounts);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    const connected = params.get('connected');
    const err = params.get('error');
    if (connected) setNotice(`Connected ${connected}`);
    if (err) setError(ERRORS[err] || `Google error: ${err}`);
    if (connected || err) setParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function connect() {
    setError('');
    try {
      const d = await api('/accounts/connect-url', { method: 'POST' });
      window.location.href = d.url;
    } catch (e) {
      setError(e.message);
    }
  }

  async function remove(acc) {
    if (!window.confirm(`Disconnect ${acc.email}? Its Google access will be revoked.`)) return;
    setError('');
    try {
      await api(`/accounts/${acc.id}`, { method: 'DELETE' });
      setNotice(`Disconnected ${acc.email}`);
      load();
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Google accounts</h1>
          <p className="text-sm text-slate-500">
            Connect the Drives you want to copy from and to. Passwords are never collected; access is granted through Google.
          </p>
        </div>
        <button className="btn-primary" onClick={connect}>+ Connect Google account</button>
      </div>

      {notice && <div className="rounded-md bg-emerald-50 p-3 text-sm text-emerald-700">{notice}</div>}
      {error && <div className="rounded-md bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      <div className="card divide-y divide-slate-100 !p-0">
        {loading && <div className="p-5 text-sm text-slate-500">Loading...</div>}
        {!loading && accounts.length === 0 && (
          <div className="p-5 text-sm text-slate-500">
            No accounts yet. Connect at least one (connect two to move files between different accounts).
          </div>
        )}
        {accounts.map((a) => (
          <div key={a.id} className="flex items-center justify-between gap-4 p-4">
            <div className="flex items-center gap-3">
              {a.picture ? (
                <img src={a.picture} alt="" referrerPolicy="no-referrer" className="h-9 w-9 rounded-full" />
              ) : (
                <div className="flex h-9 w-9 items-center justify-center rounded-full bg-indigo-100 text-indigo-700">
                  {a.email[0].toUpperCase()}
                </div>
              )}
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-slate-900">{a.email}</span>
                  {a.hasPhotosScope ? (
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                      Drive + Photos
                    </span>
                  ) : (
                    <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                      Drive only
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-500">Connected {formatDate(a.createdAt)}</div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {!a.hasPhotosScope && (
                <button className="btn-secondary" onClick={connect}>Reconnect for Photos</button>
              )}
              <button className="btn-danger" onClick={() => remove(a)}>Disconnect</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
