import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { client, onSessionExpired } from '../api/index.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [booting, setBooting] = useState(true);

  // On page load, try to restore the session from the refresh cookie.
  useEffect(() => {
    client
      .restoreSession()
      .then((s) => setUser(s.user))
      .catch(() => setUser(null))
      .finally(() => setBooting(false));
    return onSessionExpired(() => setUser(null));
  }, []);

  const login = useCallback(async (email, password) => {
    const session = await client.login(email, password);
    setUser(session.user);
    return session.user;
  }, []);

  const logout = useCallback(async () => {
    await client.logout();
    setUser(null);
  }, []);

  const value = useMemo(
    () => ({ user, booting, login, logout, hasRole: (...roles) => !!user && roles.includes(user.role) }),
    [user, booting, login, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
