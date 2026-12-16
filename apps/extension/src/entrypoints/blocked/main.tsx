import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../ui/styles/app.css';
import { Gate } from '../../ui/gate/Gate.tsx';

createRoot(document.getElementById('app') as HTMLElement).render(
  <StrictMode>
    <Gate />
  </StrictMode>,
);
