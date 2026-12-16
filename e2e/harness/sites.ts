import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Sites { port: number; close(): Promise<void> }

const page = (title: string, body = '') => `<!doctype html><meta charset="utf-8"><title>${title}</title><body>${body}</body>`;

/** One local server answers for every *.test host (Chrome maps *.test to 127.0.0.1). */
export async function startSites(): Promise<Sites> {
  let port = 0;
  const server = http.createServer((req, res) => {
    const host = (req.headers.host ?? '').split(':')[0] ?? '';
    const url = new URL(req.url ?? '/', 'http://local');
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (host === 'linker.test') {
      const t = (h: string, p = '/r/rust?q=a%20b&x=1') => `http://${h}:${port}${p}`;
      res.end(page('LINKER', `
        <a id="same" href="${t('reddit.test')}">to reddit</a>
        <a id="allowed" href="${t('other.test', '/')}">to other</a>
        <a id="prefix" href="${t('prefix.test', '/p/q?z=1')}">to prefix</a>
        <button id="open" onclick="window.open('${t('reddit.test', '/open')}')">open</button>`));
    } else if (host === 'app.test') {
      res.end(page('APP', `<script>
        addEventListener('load',()=>{ document.title='APP '+location.pathname });
        window.go=(p)=>{ history.pushState({}, '', p); document.title='APP '+location.pathname };
      </script>`));
    } else {
      res.end(page(`SITE ${host}${url.pathname}${url.search}`, '<h1>SITE</h1>'));
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
  return { port, close: () => new Promise((r) => server.close(() => r())) };
}
