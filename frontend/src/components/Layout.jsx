import { NavLink } from 'react-router-dom';
import { useAuth } from '../auth.jsx';

const linkClass = ({ isActive }) =>
  `rounded-md px-3 py-2 text-sm font-medium ${
    isActive ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:text-slate-900'
  }`;

export default function Layout({ children }) {
  const { user, logout } = useAuth();
  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-6">
            <span className="text-base font-semibold text-slate-900">Drive Migrator</span>
            <nav className="flex gap-1">
              <NavLink to="/" end className={linkClass}>New transfer</NavLink>
              <NavLink to="/transfers" className={linkClass}>Transfers</NavLink>
              <NavLink to="/accounts" className={linkClass}>Accounts</NavLink>
            </nav>
          </div>
          <div className="flex items-center gap-3 text-sm text-slate-500">
            <span className="hidden sm:inline">{user.email}</span>
            <button onClick={logout} className="btn-secondary">Log out</button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8">{children}</main>
    </div>
  );
}
