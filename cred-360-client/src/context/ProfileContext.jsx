import React, { createContext, useContext, useState, useEffect } from 'react';
import axios from '../services/api';
import { useAuth } from './AuthContext';

const ProfileContext = createContext(null);
const API = '/server/cred_360_function';

export const ProfileProvider = ({ children }) => {
  const [profileImageUrl, setProfileImageUrl] = useState(null);
  const { user } = useAuth() || {};
  const userId = user?.user_id;

  // Only once someone is signed in (no failing request on the login screen), and again if the
  // signed-in user changes.
  useEffect(() => {
    if (userId) fetchProfile(); else setProfileImageUrl(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const fetchProfile = async () => {
    try {
      const res = await axios.get(`${API}/api/profile/info`);
      if (res.data.success && res.data.profileImage) {
        setProfileImageUrl(`${API}/api/profile/image/${res.data.profileImage}`);
      }
    } catch(e) {}
  };

  const updateProfileImage = (url) => {
    setProfileImageUrl(url);
  };

  return (
    <ProfileContext.Provider value={{ profileImageUrl, updateProfileImage, fetchProfile }}>
      {children}
    </ProfileContext.Provider>
  );
};

export const useProfile = () => useContext(ProfileContext);
