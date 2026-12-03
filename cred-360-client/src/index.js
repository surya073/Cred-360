import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { initScrollLock } from './utils/scrollLock';

initScrollLock();

// Remove "index.html" from URL if present (common in hash-based routing setups)
if (window.location.pathname.includes("index.html")) {
  const cleanUrl = window.location.href.replace("index.html", "");
  window.history.replaceState({}, "", cleanUrl);
}

const render = () => {
  const root = ReactDOM.createRoot(document.getElementById('root'));
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
};

// Local UI preview (REACT_APP_PREVIEW=1): answer every API call with dummy data, no backend or
// sign-in needed. The constant check lets the production build drop this branch entirely.
if (process.env.NODE_ENV !== 'production' && process.env.REACT_APP_PREVIEW === '1') {
  Promise.all([import('axios'), import('./services/previewMock')]).then(([ax, mock]) => {
    mock.default(ax.default);
    render();
  });
} else {
  render();
}
