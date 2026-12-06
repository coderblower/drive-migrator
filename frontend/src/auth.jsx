import { createContext, useContext, useEffect, useState } from 'react';
import { api } from './api.js';

const AuthContext = createContext(null);
export const useAuth = () => useContext(AuthContext);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api('/auth/me')
      .then((d) => setUser(d.user))
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
  }, []);

  const value = {
    user,
    loading,
    async login(email, password) {
      const d = await api('/auth/login', { method: 'POST', body: { email, password } });
      setUser(d.user);
    },
    async register(email, password, name) {
      const d = await api('/auth/register', { method: 'POST', body: { email, password, name } });
      setUser(d.user);
    },
    async logout() {
      await api('/auth/logout', { method: 'POST' });
      setUser(null);
    },
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
