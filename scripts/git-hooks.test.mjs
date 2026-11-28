import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import { test } from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const environment = { ...process.env, NO_COLOR: '1' };
// A test launched from a hook must not reuse the parent repository's Git index.
for (const key of Object.keys(environment)) {
  if (key.startsWith('GIT_')) delete environment[key];
}

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'tractor-hooks-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const file of [
    '.githooks',
    '.gitignore',
    '.prettierignore',
    '.prettierrc.json',
    '.secretlintrc.json',
    '.stylua.toml',
    'commitlint.config.js',
    'eslint.config.js',
    'lint-staged.config.js',
    'tsconfig.json',
    'scripts/install-hooks.mjs',
    'scripts/check-sensitive-paths.mjs',
    'scripts/check-shell.mjs',
  ]) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    cpSync(join(root, file), join(cwd, file), { recursive: true });
  }
  symlinkSync(
    join(root, 'node_modules'),
    join(cwd, 'node_modules'),
    'junction',
  );
  const scripts = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8'),
  ).scripts;
  writeFileSync(
    join(cwd, 'package.json'),
    JSON.stringify({ type: 'module', scripts }),
  );
  function run(command, args) {
    const result = spawnSync(command, args, {
      cwd,
      env: environment,
      encoding: 'utf8',
      timeout: 60000,
    });
    if (result.error) throw result.error;
    return { ...result, output: result.stdout + result.stderr };
  }
  function git(...args) {
    return run('git', args);
  }
  function put(file, contents, stage = true) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), contents);
    if (stage) assert.equal(git('add', '--force', '--', file).status, 0);
  }
  assert.equal(git('init', '--quiet').status, 0);
  git('config', 'user.name', 'Hook Test');
  git('config', 'user.email', 'hooks@example.invalid');
  put('backend/src/probe.ts', 'export const value = 1;\n');
  assert.equal(git('add', '.').status, 0);
  const initial = git(
    '-c',
    'core.hooksPath=/dev/null',
    'commit',
    '--quiet',
    '-m',
    'test: create hook fixture',
  );
  assert.equal(initial.status, 0, initial.output);
  assert.equal(run(process.execPath, ['scripts/install-hooks.mjs']).status, 0);
  assert.equal(
    git('config', '--get', 'core.hooksPath').stdout.trim(),
    '.githooks',
  );
  return { cwd, git, put, run };
}

test('accepts staged code while preserving unstaged and untracked changes', (t) => {
  const { cwd, git, put } = fixture(t);
  const staged = 'export const value = 2;\n';
  const unstaged = 'export const bad_name: number = "broken";\n';
  put('backend/src/probe.ts', staged);
  put('backend/src/probe.ts', unstaged, false);
  put('backend/src/untracked.ts', 'this is not TypeScript', false);
  put('notes with spaces.md', '# Notes\n');
  const result = git('commit', '-m', 'test: update hook fixture');
  assert.equal(result.status, 0, result.output);
  assert.equal(git('show', 'HEAD:backend/src/probe.ts').stdout, staged);
  assert.equal(
    readFileSync(join(cwd, 'backend/src/probe.ts'), 'utf8'),
    unstaged,
  );
  assert.equal(
    readFileSync(join(cwd, 'backend/src/untracked.ts'), 'utf8'),
    'this is not TypeScript',
  );
});

test('rejects staged naming violations even when the worktree fixes them', (t) => {
  const { cwd, git, put } = fixture(t);
  const staged = 'export const bad_name = 2;\n';
  const unstaged = 'export const goodName = 2;\n';
  put('backend/src/probe.ts', staged);
  put('backend/src/probe.ts', unstaged, false);
  const result = git('commit', '-m', 'test: update hook fixture');
  assert.notEqual(result.status, 0);
  assert.match(result.output, /naming-convention/);
  assert.equal(git('show', ':backend/src/probe.ts').stdout, staged);
  assert.equal(
    readFileSync(join(cwd, 'backend/src/probe.ts'), 'utf8'),
    unstaged,
  );
});

for (const [name, contents, output] of [
  ['lint', 'export const value = 1;\ndebugger;\n', /no-debugger/],
  [
    'code smells',
    'export function compare(value: number) {\n  return value > value;\n}\n',
    /no-identical-expressions/,
  ],
  ['formatting', 'export const value=2;\n', /Prettier|prettier/],
  ['types', "export const value: number = 'wrong';\n", /not assignable/],
]) {
  test(`rejects ${name}`, (t) => {
    const { git, put } = fixture(t);
    put('backend/src/probe.ts', contents);
    const result = git('commit', '-m', 'test: update hook fixture');
    assert.notEqual(result.status, 0);
    assert.match(result.output, output);
  });
}

test('rejects credentials in an otherwise unrecognized text file and masks the value', (t) => {
  const { git, put } = fixture(t);
  const credential = [
    'postgres://tractor:',
    'synthetic-test-password',
    '@production.invalid:5432/tractor',
  ].join('');
  put('credentials.txt', credential + '\n');
  const result = git('commit', '-m', 'test: add credential fixture');
  assert.notEqual(result.status, 0);
  assert.match(result.output, /PostgreSQLConnection/);
  assert.ok(!result.output.includes(credential));
});

test('rejects force-added environment files, private keys, and saved hands', (t) => {
  const { git, put } = fixture(t);
  for (const file of ['.env', 'private.pem', 'backend/data/matches/hand.json'])
    put(file, '{}\n');
  const result = git('commit', '-m', 'test: add forbidden files');
  assert.notEqual(result.status, 0);
  assert.match(result.output, /Do not commit credentials/);
});

test('allows only the documented development database URLs', (t) => {
  const { cwd, git, put } = fixture(t);
  for (const file of ['.env.example', 'README.md'])
    cpSync(join(root, file), join(cwd, file));
  git('add', '.env.example', 'README.md');
  const result = git('commit', '-m', 'docs: document local database');
  assert.equal(result.status, 0, result.output);
  put(
    'database.txt',
    [
      'postgres://',
      'tractor:tractor-local-only@',
      'production.invalid:5432/tractor\n',
    ].join(''),
  );
  assert.notEqual(git('commit', '-m', 'test: add database fixture').status, 0);
});

test('checks Lua, Luau, and shell syntax and formatting', (t) => {
  const { git, put } = fixture(t);
  put('roblox/probe.lua', 'local value = 1\nreturn value\n');
  put('roblox/probe.luau', 'local value: number = 1\nreturn value\n');
  put('scripts/probe.sh', '#!/bin/sh\nset -eu\n');
  const accepted = git('commit', '-m', 'test: add language fixtures');
  assert.equal(accepted.status, 0, accepted.output);
  put('roblox/probe.luau', 'local value=1\nreturn value\n');
  const rejected = git('commit', '-m', 'test: update language fixture');
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.output, /stylua/);
  git('restore', '--staged', '--worktree', 'roblox/probe.luau');
  put('roblox/probe.lua', 'local =\n');
  const invalidLua = git('commit', '-m', 'test: update lua syntax');
  assert.notEqual(invalidLua.status, 0);
  assert.match(invalidLua.output, /stylua/);
  git('restore', '--staged', '--worktree', 'roblox/probe.lua');
  put('scripts/probe.sh', '#!/bin/sh\nif then\n');
  const invalidShell = git('commit', '-m', 'test: update shell syntax');
  assert.notEqual(invalidShell.status, 0);
  assert.match(invalidShell.output, /[Ss]yntax error/);
});

test('validates commit messages independently of staged code', (t) => {
  const { git, put } = fixture(t);
  put('notes.md', '# Notes\n');
  for (const message of [
    'Fix room validation',
    'fix room validation',
    'unknown: update room validation',
    'fix: ',
    'fix: update room validation.',
    'fix: ' + 'x'.repeat(70),
  ]) {
    const result = git('commit', '-m', message);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /found \d+ problems?/);
  }
  for (const message of [
    'fix(rooms): reject stale commands',
    'feat: add room validation',
    'docs: describe room commands',
    'feat(api)!: rename room command\n\nBREAKING CHANGE: use the new command name',
  ]) {
    const result = git('commit', '--allow-empty', '-m', message);
    assert.equal(result.status, 0, result.output);
  }
});

test('installation succeeds without Git metadata, as in Docker builds', (t) => {
  const { cwd, run } = fixture(t);
  rmSync(join(cwd, '.git'), { recursive: true });
  const result = run(process.execPath, ['scripts/install-hooks.mjs']);
  assert.equal(result.status, 0, result.output);
});
