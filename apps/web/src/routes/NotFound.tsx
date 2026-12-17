import { useEffect } from 'react';
import { Link } from '../router.tsx';

export default function NotFound() {
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.append(meta);
    return () => meta.remove();
  }, []);
  return (
    <section className="hub-section" aria-labelledby="nf-title" data-testid="not-found">
      <h1 className="hub-h1" id="nf-title">That page doesn’t exist.</h1>
      <p className="hub-lede hub-measure">Check the address, or go back to the start.</p>
      <p><Link to="/" className="lk-btn lk-btn--secondary">Go to the home page</Link></p>
    </section>
  );
}
