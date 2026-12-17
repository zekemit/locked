import { loadEnv, type Plugin } from 'vite';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const EXTENSION_ID = /^[a-p]{32}$/;

/** C-BRG-03: a production build without a valid extension id would ship a hub that can never find its extension, so it fails the build. */
function requireExtensionId(): Plugin {
  return {
    name: 'locked:require-extension-id',
    config(_c, { mode, command }) {
      if (command !== 'build' || mode !== 'production') return;
      const id = loadEnv(mode, process.cwd(), 'VITE_')['VITE_EXTENSION_ID'] ?? process.env['VITE_EXTENSION_ID'];
      if (!id) throw new Error('VITE_EXTENSION_ID is missing. Set it to the extension id (32 letters a-p) before a production build.');
      if (!EXTENSION_ID.test(id)) throw new Error('VITE_EXTENSION_ID must be 32 lowercase letters a-p, the form Chrome uses for extension ids.');
    },
  };
}

export default defineConfig({
  plugins: [requireExtensionId(), react(), tailwindcss()],
  server: { port: 5173, strictPort: true },
  build: { sourcemap: false, target: 'es2023', cssCodeSplit: false },
});
