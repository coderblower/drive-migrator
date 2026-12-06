import { useEffect, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';

export default function Login() {
  const { user, login, register } = useAuth();
  const navigate = useNavigate();
  const [mode, setMode] = useState('login');
  const [allowRegistration, setAllowRegistration] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api('/auth/config')
      .then((d) => {
        setAllowRegistration(d.allowRegistration);
        if (d.allowRegistration && !localStorage.getItem('dm_seen_login')) setMode('register');
      })
      .catch(() => {});
  }, []);

  if (user) return <Navigate to="/" replace />;

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (mode === 'login') await login(form.email, form.password);
      else await register(form.email, form.password, form.name);
      localStorage.setItem('dm_seen_login', '1');
      navigate('/');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <form onSubmit={submit} className="card w-full max-w-sm space-y-4">
        <div>
          <h1 className="text-xl font-semibold">Drive Migrator</h1>
          <p className="text-sm text-slate-500">
            {mode === 'login' ? 'Log in to continue' : 'Create your account'}
          </p>
        </div>
        {error && <div className="rounded-md bg-red-50 p-3 text-sm text-red-700">{error}</div>}
        {mode === 'register' && (
          <input className="input" placeholder="Name (optional)" value={form.name} onChange={set('name')} />
        )}
        <input className="input" type="email" required placeholder="Email" value={form.email} onChange={set('email')} />
        <input
          className="input"
          type="password"
          required
          minLength={8}
          placeholder="Password (min 8 characters)"
          value={form.password}
          onChange={set('password')}
        />
        <button className="btn-primary w-full" disabled={busy}>
          {busy ? 'Please wait...' : mode === 'login' ? 'Log in' : 'Create account'}
        </button>
        {allowRegistration && (
          <button
            type="button"
            className="w-full text-center text-sm text-indigo-600 hover:underline"
            onClick={() => {
              setError('');
              setMode(mode === 'login' ? 'register' : 'login');
            }}
          >
            {mode === 'login' ? 'Need an account? Register' : 'Already have an account? Log in'}
          </button>
        )}
      </form>
    </div>
  );
}
