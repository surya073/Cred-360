import React from 'react';

// Local UI preview only (REACT_APP_PREVIEW=1). There is no Catalyst here, so show a saved copy of the real
// sign-in page (served by a throwaway static server) to review how the embedded form is styled.
// Loaded lazily from Login.jsx behind the preview flag, so it never reaches the production build.
const PreviewSignin = ({ theme }) => (
  <iframe
    key={theme}
    title="Sign in (preview)"
    src={`http://localhost:8791/signin-${theme === 'dark' ? 'dark' : 'light'}.html`}
    style={{ height: 380 }}
  />
);

export default PreviewSignin;
