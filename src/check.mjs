import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { readBaseline } from './git-baseline.mjs';

const MiB = 1024 * 1024;
const MAX_FILE = 8 * MiB;
const MAX_TOTAL = 64 * MiB;
const MAX_SQL = 1024;
const MAX_ENTRIES = 10000;
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const isSql = name => /\.sql$/i.test(name);

// Date.parse can roll 31 February into March. Round-trip a UTC timestamp rather
// than treating every sequence of fourteen digits as a valid migration version.
function versionOf(name) {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})_(.+)\.sql$/u.exec(name);
  if (!match || !match[7].trim() || /[\u0000-\u001f\u007f]/u.test(name)) return null;
  const [, yr, mo, day, hr, min, sec] = match;
  const iso = yr + '-' + mo + '-' + day + 'T' + hr + ':' + min + ':' + sec + '.000Z';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== iso) return null;
  return yr + mo + day + hr + min + sec;
}

function migrationDirectory(cwd, directory) {
  if (typeof directory !== 'string' || !directory.trim() || directory.includes('\0')) {
    throw new Error('Migration directory must be a non-empty path.');
  }
  const absolute = resolve(cwd, directory);
  const local = relative(cwd, absolute);
  if (isAbsolute(local) || local === '..' || local.startsWith('..' + sep)) {
    throw new Error('Migration directory must be inside the working directory.');
  }
  let dir = cwd;
  for (const component of local.split(sep).filter(Boolean)) {
    dir = join(dir, component);
    const stat = lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error('Expected a directory, not a symlink or file: ' + JSON.stringify(dir));
    }
  }
  return dir;
}

function readMigration(path, remaining) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('Not a regular migration file: ' + JSON.stringify(path));
    const max = Math.min(MAX_FILE, remaining);
    const tooBig = () => new Error('Migration input exceeds 8 MiB per file or 64 MiB total: ' + JSON.stringify(path));
    if (stat.size > max) throw tooBig();
    const chunks = [];
    let size = 0;
    for (;;) {
      const buf = Buffer.allocUnsafe(Math.min(64 * 1024, max - size + 1));
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      size += n;
      if (size > max) throw tooBig();
      chunks.push(buf.subarray(0, n));
    }
    const bytes = Buffer.concat(chunks, size);
    return { size, sha256: createHash('sha256').update(bytes).digest('hex'), empty: !bytes.toString('utf8').trim() };
  } finally {
    closeSync(fd);
  }
}

// Inventory nested directories only to report misplaced SQL. Never open nested
// files, special files, or symlink targets; SQL is hashed as bytes, not run.
function scan(root, report) {
  let total = 0;
  let entries = 0;
  const files = [];
  const pending = [''];
  while (pending.length) {
    const prefix = pending.pop();
    const path = join(root, prefix);
    if (realpathSync(path) !== path) throw new Error('Migration directory changed during scan.');
    const handle = opendirSync(path);
    try {
      for (let entry; (entry = handle.readSync()) !== null;) {
        if (++entries > MAX_ENTRIES) throw new Error('More than 10,000 directory entries; narrow --dir.');
        const name = prefix ? prefix + '/' + entry.name : entry.name;
        if (entry.isSymbolicLink()) {
          report('SYMLINK', name, 'Symlinks are not supported in the migrations directory.');
        } else if (entry.isDirectory()) {
          if (isSql(entry.name)) report('UNSUPPORTED_ENTRY', name, 'A migration must be a regular file.');
          pending.push(name);
        } else if (isSql(entry.name)) {
          if (!entry.isFile()) {
            report('UNSUPPORTED_ENTRY', name, 'A migration must be a regular file.');
          } else if (prefix) {
            report('NESTED_SQL', name, 'Move the SQL migration to the top level.');
          } else {
            if (files.length >= MAX_SQL) throw new Error('More than 1,024 top-level migrations; narrow --dir.');
            const { size, sha256, empty } = readMigration(join(root, name), MAX_TOTAL - total);
            total += size;
            files.push({ name, sha256 });
            if (empty) report('EMPTY_SQL', name, 'SQL file is empty or contains only whitespace.');
          }
        }
      }
    } finally {
      handle.closeSync();
    }
  }
  return files.sort((a, b) => compare(a.name, b.name));
}

/** Read-only, synchronous check of a local migration directory and optional Git baseline. */
export function checkMigrations({ directory = 'supabase/migrations', baseRef, cwd = process.cwd() } = {}) {
  if (baseRef !== undefined && (typeof baseRef !== 'string' || !baseRef.trim())) {
    throw new Error('Git baseline must be a non-empty ref.');
  }
  // Accept the user's cwd as the trust anchor, even when its spelling contains
  // a platform symlink; reject symlink components below that point.
  const originalCwd = resolve(cwd);
  const working = realpathSync(originalCwd);
  if (!lstatSync(working).isDirectory()) throw new Error('Working directory is not a directory.');
  const local = typeof directory === 'string' && isAbsolute(directory) ? relative(originalCwd, directory) || '.' : directory;
  const root = migrationDirectory(working, local);
  const findings = [];
  const report = (code, file, message, related) => findings.push({ code, file, message, ...(related ? { related } : {}) });
  const files = scan(root, report);
  const versions = new Map();
  for (const { name } of files) {
    const ver = versionOf(name);
    if (!ver) {
      report('INVALID_NAME', name, 'Expected a valid UTC YYYYMMDDHHmmss timestamp, underscore, description and lowercase .sql extension.');
    } else if (versions.has(ver)) {
      report('DUPLICATE_VERSION', name, 'Timestamp is already used by another migration.', versions.get(ver));
    } else {
      versions.set(ver, name);
    }
  }

  let baseline = null;
  if (baseRef !== undefined) {
    const previous = readBaseline({ cwd: working, directory: relative(working, root) || '.', baseRef });
    baseline = { commit: previous.commit };
    const byName = new Map(files.map(file => [file.name, file.sha256]));
    const historic = new Set(previous.files.map(file => file.name));
    let latest = null;
    for (const { name, sha256 } of previous.files) {
      const ver = versionOf(name);
      if (ver && (!latest || ver > latest)) latest = ver;
      if (!byName.has(name)) {
        report('DELETED_MIGRATION', name, 'Baseline migration is missing under its original name.');
      } else if (byName.get(name) !== sha256) {
        report('MODIFIED_MIGRATION', name, 'Contents differ from the Git baseline.');
      }
    }
    for (const { name } of files) {
      const ver = versionOf(name);
      if (!historic.has(name) && ver && latest && ver <= latest) {
        report('BACKDATED_MIGRATION', name, 'New timestamp must be later than baseline version ' + latest + '.');
      }
    }
  }
  findings.sort((a, b) => compare(a.file, b.file) || compare(a.code, b.code) || compare(a.message, b.message));
  return { ok: findings.length === 0, findings, files, baseline };
}
