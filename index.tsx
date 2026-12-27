import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { hideSplash } from './lib/nativeApp';

// The launch screen hides as soon as the first screen is ready (see App.tsx).
// This is only a safety net in case that never happens.
setTimeout(hideSplash, 3000);

// After an update, a page opened earlier asks for screen files that are gone. Load the new version,
// at most once a minute so a real fault still shows.
window.addEventListener('vite:preloadError', (event) => {
  const key = 'pg_reloaded_for_update';
  if (Date.now() - Number(sessionStorage.getItem(key) || 0) < 60_000) return;
  sessionStorage.setItem(key, String(Date.now()));
  event.preventDefault();
  window.location.reload();
});

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
root.render(<App />);