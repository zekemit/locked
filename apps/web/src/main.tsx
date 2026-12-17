import { lazy, StrictMode, Suspense, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { ExtensionProvider } from './bridge/useExtension.tsx';
import { Layout } from './components/Layout.tsx';
import { resolve, usePath } from './router.tsx';
import Home from './routes/Home.tsx';
import NotFound from './routes/NotFound.tsx';
import Presets from './routes/Presets.tsx';
import Privacy from './routes/Privacy.tsx';
import './styles/app.css';

// The only route with charts is split out, so Home stays small.
const Insights = lazy(() => import('./routes/Insights.tsx'));

const TITLES = {
  '/': 'Locked: block sites, keep the reason',
  '/presets': 'Presets · Locked',
  '/insights': 'Insights · Locked',
  '/privacy': 'Privacy · Locked',
} as const;

function useTheme(): void {
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = (): void => {
      if (mq.matches) document.documentElement.setAttribute('data-theme', 'dark');
      else document.documentElement.removeAttribute('data-theme');
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);
}

function App() {
  useTheme();
  const path = resolve(usePath());
  useEffect(() => {
    document.title = path ? TITLES[path] : 'Page not found · Locked';
  }, [path]);
  return (
    <ExtensionProvider>
      <Layout>
        <Suspense fallback={<p className="lk-secondary hub-section" role="status">Loading…</p>}>
          {path === '/' && <Home />}
          {path === '/presets' && <Presets />}
          {path === '/insights' && <Insights />}
          {path === '/privacy' && <Privacy />}
          {path === null && <NotFound />}
        </Suspense>
      </Layout>
    </ExtensionProvider>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
