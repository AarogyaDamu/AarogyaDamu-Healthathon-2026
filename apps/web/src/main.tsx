import { StrictMode } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { AuthProvider } from './context/AuthContext';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthProvider>
      {import.meta.env.VITE_LOCAL_PILOT === 'true' && (
        <div className="bg-amber-500 px-3 py-1 text-center text-xs font-bold tracking-wide text-slate-950" role="banner">
          LOCAL PILOT / TEST DATA ONLY — Synthetic clinic environment (not for real patient records)
        </div>
      )}
      <App />
    </AuthProvider>
  </StrictMode>
);