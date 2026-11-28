export default {
  '*': [
    'node scripts/check-sensitive-paths.mjs',
    'secretlint --no-gitignore --no-glob',
    'prettier --check --ignore-unknown',
  ],
  '*.{js,mjs,cjs,ts,tsx}': 'eslint --max-warnings=0',
  '*.{ts,tsx}': () => 'tsc --noEmit',
  '*.lua': 'stylua --check --syntax Lua54',
  '*.luau': 'stylua --check --syntax Luau',
  '*.sh': 'node scripts/check-shell.mjs',
};
