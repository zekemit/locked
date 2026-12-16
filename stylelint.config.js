export default {
  plugins: ['./tooling/stylelint-plugin-locked.mjs'],
  ignoreFiles: ['**/dist/**', '**/.output/**', '**/.wxt/**', '**/node_modules/**', 'tooling/fixtures/**'],
  rules: {
    'locked/motion-tokens-only': true,
    'locked/compositor-only-motion': true,
  },
};
