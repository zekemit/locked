import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

/**
 * Dev and test builds carry a fixed public key so the extension id is stable (D13).
 * Production builds never include a key (I-MAN-01); the Web Store assigns the id.
 */
const DEV_PUBLIC_KEY = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAp5yAlcB5h+bDvSKpMPxW7gt7V1b3OuM4Ck19jDioUkWAL6MDlaPkMAxsqpIGlqJApkMWJEDeg2/CN7AoA1Xx0aqydcr2iNqQ3EwDliMm4fe0UJuzNVL7dk5ZtPU4mH2RdE71kFnhWluDOf2pBwgbgtKKXq6fzuDiZw1vvar/4jIqysYKc2aKLn9NIPkTZkJYDTTxmdm9orH0Vge7BlthFJGCzr4CNNXdEpCIBiaY5/Rpi78NfwBNPHcW8VjmNwMW7dnlkgj6TCUlLo+Ae0HcXjTEvGq48lvAVN6d/BHtR1/T65hqHTyQ0chN3hXoSbTxKqhYvEc0Ow7Wvbtm5hFOEQIDAQAB';

const HUB = 'https://locked.innocloud.net/*';

export default defineConfig({
  srcDir: 'src',
  // `LOCKED_V11=1 wxt build --mode test` builds the "next version" used by the update test (I-UPD-01) next to the normal test build.
  outDirTemplate: process.env.LOCKED_V11 ? '{{browser}}-mv{{manifestVersion}}{{modeSuffix}}-v11' : '{{browser}}-mv{{manifestVersion}}{{modeSuffix}}',
  modules: ['@wxt-dev/module-react'],
  vite: ({ mode }) => ({
    plugins: [tailwindcss()],
    // Test hooks (clock, idle injection, DNR poisoning) exist only when this is true, and the bundler removes them otherwise.
    // The test build must run the production React (no StrictMode double effects, no dev warnings), so NODE_ENV is pinned.
    define: { __LOCKED_TEST__: JSON.stringify(mode === 'test'), __LOCKED_TEST_SCHEMA__: JSON.stringify(mode === 'test' && process.env.LOCKED_V11 ? 2 : 0), 'process.env.NODE_ENV': JSON.stringify('production') },
    // Pinned with NODE_ENV above: production React needs the production JSX runtime (no jsxDEV).
    oxc: { jsx: { development: false } },
    build: { sourcemap: false },
  }),
  manifest: ({ mode }) => ({
    name: 'Locked',
    ...(mode === 'test' && process.env.LOCKED_V11 ? { version: '1.1.0' } : {}),
    description: 'A calm, local-first site blocker. Your rules and data never leave this browser.',
    minimum_chrome_version: '128',
    incognito: 'spanning',
    permissions: ['declarativeNetRequestWithHostAccess', 'storage', 'alarms', 'webNavigation', 'idle'],
    host_permissions: ['<all_urls>'],
    web_accessible_resources: [{ resources: ['blocked.html'], matches: ['<all_urls>'], use_dynamic_url: true }],
    content_security_policy: { extension_pages: "script-src 'self'; object-src 'none'; base-uri 'none'; connect-src 'none'" },
    externally_connectable: { matches: mode === 'production' ? [HUB] : [HUB, 'http://localhost:5173/*'] },
    ...(mode === 'production' ? {} : { key: DEV_PUBLIC_KEY }),
  }),
});
