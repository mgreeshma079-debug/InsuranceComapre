import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { api, onSessionChange, refresh, setSession } from './api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    onSessionChange(setUser);
    refresh().finally(() => setReady(true));
  }, []);

  const value = useMemo(() => ({
    user,
    ready,
    async login(email, password) { setSession(await api('/auth/login', { method: 'POST', body: { email, password } })); },
    async register(form) { setSession(await api('/auth/register', { method: 'POST', body: form })); },
    async logout() { await api('/auth/logout', { method: 'POST' }).catch(() => null); setSession(null); },
  }), [user, ready]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
