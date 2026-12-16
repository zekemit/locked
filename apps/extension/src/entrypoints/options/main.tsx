import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../ui/styles/app.css';
import { Options } from '../../ui/options/Options.tsx';

createRoot(document.getElementById('app') as HTMLElement).render(
  <StrictMode>
    <Options />
  </StrictMode>,
);
