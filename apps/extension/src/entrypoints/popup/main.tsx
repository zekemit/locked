import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../ui/styles/app.css';
import { Popup } from '../../ui/popup/Popup.tsx';

createRoot(document.getElementById('app') as HTMLElement).render(
  <StrictMode>
    <Popup />
  </StrictMode>,
);
