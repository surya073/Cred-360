import React, { createContext, useContext, useEffect, useState } from 'react';

const AuthContext = createContext(null);

const API = '/server/cred_360_function';

export const AuthProvider = ({ children }) => {
  const [user, setUser]       = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Local UI preview (REACT_APP_PREVIEW=1): services/previewMock answers this fetch with a demo admin.
    fetch(`${API}/api/userinfo`, { credentials: 'include' })
      .then(async (res) => {
        // 401 = not signed in → App shows the embedded Login page
        if (res.status === 401) return null;
        return res.json();
      })
      .then((data) => {
        if (data?.user) setUser(data.user);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, []);

const logout = () => {
 const auth = window.catalyst.auth;
  auth.signOut(window.location.origin + "/app/index.html");
};

  return (
    <AuthContext.Provider value={{ user, loading, logout }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
