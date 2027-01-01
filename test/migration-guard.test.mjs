import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, renameSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkMigrations } from '../src/check.mjs';

const cli = fileURLToPath(new URL('../bin/migration-guard.mjs', import.meta.url));
const initial = '20240229010101_initial.sql';
const newer = '20240301010101_add.sql';
const older = '20240228010101_earlier.sql';
const sql = '-- Synthetic fixture only\nSELECT 1;\n';
const digest = value => createHash('sha256').update(value).digest('hex');
const codes = report => report.findings.map(item => item.code);
function fixture(t, relative = 'supabase/migrations') {
  const cwd = mkdtempSync(path.join(tmpdir(), 'migration-guard-test-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const dir = path.join(cwd, relative);
  mkdirSync(dir, { recursive: true });
  const put = (name, value = sql) => writeFileSync(path.join(dir, name), value);
  const check = (args = {}) => checkMigrations({ cwd, directory: relative, ...args });
  return { cwd, dir, put, check };
}
function run(cwd, ...args) {
  const run = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', timeout: 10000 });
  assert.ifError(run.error);
  assert.equal(run.signal, null, run.stderr);
  return run;
}
function git(cwd, ...args) {
  const out = spawnSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=' + path.join(cwd, '.no-hooks'), '-c', 'core.autocrlf=false',
    '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', timeout: 10000,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(cwd, '.no-git-config') } });
  assert.ifError(out.error);
  assert.equal(out.status, 0, out.stderr);
  return out.stdout.trim();
}
function baseline(f, seed = [initial]) {
  git(f.cwd, 'init', '-q');
  for (const name of seed) f.put(name);
  git(f.cwd, 'add', '--', '.');
  git(f.cwd, 'commit', '--allow-empty', '-qm', 'synthetic baseline');
  return git(f.cwd, 'rev-parse', 'HEAD');
}
function expectExit(result, status) {
  assert.equal(result.status, status, result.stderr + '\n' + result.stdout);
  return result;
}

test('library works outside process.cwd and hashes original bytes (including CRLF)', t => {
  const f = fixture(t, 'schema changes');
  const bytes = Buffer.from('-- dèmo\r\nSELECT 1;\r\n', 'utf8');
  f.put(initial, bytes);
  const r = f.check();
  assert.equal(r.ok, true);
  assert.equal(r.baseline, null);
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.files, [{ name: initial, sha256: digest(bytes) }]);
});
test('real Gregorian dates: leap centuries work, non-leap centuries and impossible fields do not', t => {
  const f = fixture(t);
  const good = ['20000229000000_ok.sql', '20240229235959_ok.sql'];
  for (const name of good) f.put(name);
  assert.equal(f.check().ok, true);
  const invalid = ['19000229000000', '20230229000000', '20240431000000', '20240001000000',
    '20241301000000', '20240100000000', '20240101240000', '20240101006000', '20240101000060'];
  for (const version of invalid) f.put(version + '_bad.sql');
  const r = f.check();
  assert.equal(r.ok, false);
  assert.deepEqual(r.findings.filter(x => x.code === 'INVALID_NAME').map(x => x.file).sort(),
    invalid.map(x => x + '_bad.sql').sort());
});
test('duplicate versions, whitespace-only SQL and invalid simple names produce findings', t => {
  const f = fixture(t);
  f.put(initial);
  f.put('20240229010101_again.sql');
  f.put(newer, ' \t\r\n');
  f.put('notes.sql');
  const r = f.check();
  assert.equal(r.ok, false);
  for (const code of ['DUPLICATE_VERSION','EMPTY_SQL','INVALID_NAME']) assert.ok(codes(r).includes(code), code);
  for (const item of r.findings) {
    for (const field of ['code','file','message']) assert.equal(typeof item[field], 'string');
  }
  assert.deepEqual(f.check(), r, 'findings are deterministic');
});
test('empty migrations directory succeeds without pretending a baseline exists', t => {
  const f = fixture(t);
  assert.deepEqual(f.check(), { ok: true, findings: [], files: [], baseline: null });
});
test('nested SQL is flagged, not treated as a top-level migration', t => {
  const f = fixture(t);
  mkdirSync(path.join(f.dir, 'other'));
  f.put('other/' + initial);
  const r = f.check();
  assert.ok(codes(r).includes('NESTED_SQL'));
  assert.ok(!r.files.some(x => x.name === initial));
});
test('an immediate symlink is reported without modifying its target', t => {
  const f = fixture(t);
  const target = path.join(f.cwd, 'synthetic-target');
  writeFileSync(target, sql);
  try { symlinkSync(target, path.join(f.dir, initial), 'file'); }
  catch (e) { if (e.code === 'EPERM' || e.code === 'EACCES') { t.skip('symlink creation not permitted'); return; } throw e; }
  assert.ok(codes(f.check()).includes('SYMLINK'));
  assert.equal(readFileSync(target, 'utf8'), sql);
});
test('CLI resolves its default directory from invocation directory and emits parseable JSON', t => {
  const f = fixture(t); f.put(initial);
  const before = readdirSync(f.dir);
  const r = JSON.parse(expectExit(run(f.cwd, '--format', 'json'), 0).stdout);
  assert.deepEqual(r, f.check());
  assert.deepEqual(readdirSync(f.dir), before);
  assert.equal(readFileSync(path.join(f.dir, initial), 'utf8'), sql);
});
test('CLI accepts directory paths with spaces and reports a literal option-like filename in JSON', t => {
  const f = fixture(t, 'migration set');
  const oddName = '--not a flag.sql';
  f.put(oddName);
  const r = JSON.parse(expectExit(run(f.cwd, '--dir','migration set','--format','json'), 1).stdout);
  assert.equal(r.ok, false);
  assert.ok(r.findings.some(x => x.file === oddName && x.code === 'INVALID_NAME'));
});
test('help and version are accessible without a directory, invalid flags and formats return 2', t => {
  const f = fixture(t);
  assert.match(expectExit(run(f.cwd, '--help'), 0).stdout, /--dir/);
  assert.match(expectExit(run(f.cwd, '--version'), 0).stdout, /\d+\.\d+\.\d+/);
  for (const args of [['--unknown'], ['--dir'], ['--format','xml'], ['--base'], ['--dir','no migrations']]) {
    expectExit(run(f.cwd, ...args), 2);
  }
});
test('text output identifies a failing filename and returns 1 for findings', t => {
  const f = fixture(t);
  f.put('notes.sql');
  assert.match(expectExit(run(f.cwd, '--format', 'text'), 1).stdout, /notes\.sql/);
});
test('unchanged baseline resolves to immutable commit; newer untracked migration passes', t => {
  const f = fixture(t);
  const commit = baseline(f);
  f.put(newer);
  const r = f.check({ baseRef: 'HEAD' });
  assert.deepEqual(r.baseline, { commit });
  assert.equal(r.ok, true);
  assert.deepEqual(r.files.map(x => x.name), [initial,newer]);
});
test('changed bytes vs Git are detected and checking leaves worktree and index unchanged', t => {
  const f = fixture(t);
  const commit = baseline(f);
  const altered = sql.replace('\n', '\r\n'); f.put(initial, altered);
  const state = git(f.cwd, 'status', '--porcelain=v1', '-uall');
  const r = JSON.parse(expectExit(run(f.cwd,'--base',commit,'--format','json'), 1).stdout);
  assert.ok(r.findings.some(x => x.code === 'MODIFIED_MIGRATION' && x.file === initial));
  assert.equal(git(f.cwd, 'status', '--porcelain=v1', '-uall'), state);
  assert.equal(readFileSync(path.join(f.dir,initial),'utf8'), altered);
  assert.equal(git(f.cwd,'show',commit + ':supabase/migrations/' + initial), sql.trimEnd());
});
test('deleting a previously committed migration reports its old name', t => {
  const f = fixture(t); const baseRef = baseline(f);
  rmSync(path.join(f.dir,initial));
  const r = f.check({ baseRef });
  assert.ok(r.findings.some(x => x.code === 'DELETED_MIGRATION' && x.file === initial));
});
test('renaming a historical migration does not evade deletion detection', t => {
  const f = fixture(t); const baseRef = baseline(f);
  renameSync(path.join(f.dir, initial), path.join(f.dir,newer));
  const r = f.check({ baseRef });
  assert.ok(r.findings.some(x => x.code === 'DELETED_MIGRATION' && x.file === initial));
});
test('backdating compares new files to the greatest timestamp at the base', t => {
  const f = fixture(t); const baseRef = baseline(f, [older, newer]);
  f.put(initial);
  const r = f.check({ baseRef });
  assert.ok(r.findings.some(x => x.code === 'BACKDATED_MIGRATION' && x.file === initial));
});
test('valid empty Git baseline (no historical directory) admits initial migration', t => {
  const f = fixture(t); const baseRef = baseline(f, []);
  f.put(initial);
  const r = f.check({ baseRef });
  assert.deepEqual(r.baseline, { commit: baseRef });
  assert.equal(r.ok, true);
});
test('missing Git ref fails as operational error, not a clean/empty baseline', t => {
  const f = fixture(t); baseline(f);
  assert.throws(() => f.check({ baseRef: 'absent-fixture-ref' }));
  expectExit(run(f.cwd,'--base','absent-fixture-ref','--format','json'), 2);
});
test('option-like ref is not interpreted as a Git command option', t => {
  const f = fixture(t); baseline(f);
  expectExit(run(f.cwd,'--base','--version'), 2);
});
