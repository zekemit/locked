import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Sites { port: number; close(): Promise<void>; url(host: string, path?: string): string }

const page = (title: string, body = '') => `<!doctype html><meta charset="utf-8"><title>${title}</title><body>${body}</body>`;

// 1x1 transparent PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/** One local server answers for every *.test host (Chrome maps *.test to 127.0.0.1). */
export async function startSites(): Promise<Sites> {
  let port = 0;
  const server = http.createServer((req, res) => {
    const host = (req.headers.host ?? '').split(':')[0] ?? '';
    const url = new URL(req.url ?? '/', 'http://local');
    const t = (h: string, p = '/') => `http://${h}:${port}${p}`;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (url.pathname === '/img.png') {
      res.setHeader('content-type', 'image/png');
      res.setHeader('access-control-allow-origin', '*');
      return void res.end(PNG);
    }
    if (url.pathname === '/data.json') {
      res.setHeader('content-type', 'application/json');
      res.setHeader('access-control-allow-origin', '*');
      return void res.end(JSON.stringify({ host }));
    }
    if (host === 'linker.test') {
      res.end(page('LINKER', `<a id="same" href="${t('reddit.test', '/r/rust?q=a%20b&x=1')}">to reddit</a>`));
    } else if (host === 'app.test') {
      res.end(page('APP', `<script>
        addEventListener('load',()=>{ document.title='APP '+location.pathname });
        window.go=(p)=>{ history.pushState({}, '', p); document.title='APP '+location.pathname };
      </script>`));
    } else if (host === 'subres.test') {
      res.end(page('SUBRES', `<iframe id="f" src="${t('reddit.test', '/frame')}"></iframe><img id="i" src="${t('reddit.test', '/img.png')}">`));
    } else if (host === 'pwa.test') {
      if (url.pathname === '/sw.js') {
        res.setHeader('content-type', 'text/javascript');
        res.setHeader('service-worker-allowed', '/');
        return void res.end(`
          const CACHE = 'pwa-v1';
          self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.put('/shell', new Response('<!doctype html><title>PWA SHELL</title><h1>shell</h1>', { headers: { 'content-type': 'text/html' } }))).then(() => self.skipWaiting())));
          self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
          self.addEventListener('fetch', (e) => { if (e.request.mode === 'navigate' && new URL(e.request.url).pathname === '/shell') e.respondWith(caches.match('/shell')); });
        `);
      }
      res.end(page('PWA HOME', `<script>navigator.serviceWorker.register('/sw.js').then(()=>navigator.serviceWorker.ready).then(()=>{document.title='PWA READY'})</script>`));
    } else if (host === 'unload.test') {
      res.end(page('UNLOAD', `<input id="x"><script>addEventListener('beforeunload',(e)=>{e.preventDefault();e.returnValue='stay'})</script>`));
    } else {
      res.end(page(`SITE ${host}${url.pathname}${url.search}`, '<h1>SITE</h1>'));
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
  return { port, url: (host, path = '/') => `http://${host}:${port}${path}`, close: () => new Promise((r) => server.close(() => r())) };
}
