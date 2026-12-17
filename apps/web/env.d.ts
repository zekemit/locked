/// <reference types="vite/client" />
interface ImportMetaEnv {
  /** The extension's Chrome Web Store id (32 letters a-p). Required by production builds (C-BRG-03). */
  readonly VITE_EXTENSION_ID?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
declare module '*.css';
