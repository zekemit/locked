import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './app.css';

function Probe() {
  const [n] = useState(40);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.style.setProperty('--probe', '1');
    ref.current?.style.setProperty('width', '55px');
  }, []);
  return (
    <main className="p-4 text-sm">
      <h1 className="text-lg font-medium">CSP spike</h1>
      <div id="tailwind" className="p-4">tailwind class</div>
      <div id="react-style" style={{ width: n, background: 'rgb(1, 2, 3)' }}>react style prop</div>
      <div id="cssom" ref={ref}>cssom</div>
      <svg id="svg" width="120" height="20" viewBox="0 0 120 20" aria-hidden="true">
        <rect id="svg-attr" x="0" y="0" width={n} height="8" fillOpacity={0.5} />
        <circle className="ring" cx="100" cy="10" r="8" fill="none" stroke="currentColor" strokeDasharray="50" strokeDashoffset={12} />
      </svg>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Probe /></StrictMode>);
