import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

const MiB = 1024 ** 2;
const TREE_LIMIT = 2 * MiB;
const BLOB_LIMIT = 8 * MiB;
const TOTAL_LIMIT = 64 * MiB;
const FILE_LIMIT = 1024;
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function git(cwd, args, label, maxBuffer = TREE_LIMIT) {
  try {
    return execFileSync('git', ['--no-pager', '--no-replace-objects', '--literal-pathspecs', ...args], {
      cwd, maxBuffer, timeout: 15_000, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' },
    });
  } catch (cause) {
    if (cause.code === 'ENOENT') throw new Error('Git executable or working directory not found.', { cause });
    if (cause.code === 'ENOBUFS') throw new Error(`${label}: Git output exceeds the safety limit.`, { cause });
    if (cause.code === 'ETIMEDOUT') throw new Error(`${label}: Git timed out.`, { cause });
    throw new Error(label, { cause });
  }
}

function treeEntries(root, tree, name) {
  const args = ['ls-tree', '-lz', tree];
  if (name !== undefined) args.push('--', name);
  const bytes = git(root, args, 'Cannot read the baseline tree; is the full Git history available?');
  if (!bytes.length) return [];
  let listing;
  try { listing = decoder.decode(bytes); }
  catch { throw new Error('Unsupported non-UTF-8 path in the baseline migration tree.'); }
  if (!listing.endsWith('\0')) throw new Error('Incomplete Git tree listing.');
  return listing.slice(0, -1).split('\0').map(row => {
    const tab = row.indexOf('\t');
    const header = /^(\d{6}) (blob|tree|commit) ([0-9a-f]+) +(-|\d+)$/.exec(row.slice(0, tab));
    if (tab < 0 || !header || !OID.test(header[3])) throw new Error('Malformed Git tree entry.');
    return { mode: header[1], type: header[2], oid: header[3], size: Number(header[4]), name: row.slice(tab + 1) };
  });
}

/**
 * Read original bytes from the committed Git tree, without running migrations,
 * touching the index, or following symlinks. The directory is relative to cwd
 * (or absolute within the same checkout); only its immediate SQL files count.
 * A legitimately new directory has an empty baseline, but an unknown or
 * unavailable commit, or a non-directory in its path, is never treated as new.
 *
 * @param {{cwd:string, directory:string, baseRef:string}} options
 * @returns {{commit:string, files:Array<{name:string, sha256:string}>}}
 */
export function readBaseline({ cwd, directory, baseRef }) {
  for (const [label, value] of Object.entries({ cwd, directory, baseRef })) {
    if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) {
      throw new Error(`Invalid ${label}: expected a nonempty string without NUL.`);
    }
  }
  const workdir = realpathSync(cwd);
  const rootBytes = git(workdir, ['rev-parse', '--show-toplevel'], 'Not inside a Git working tree.');
  const root = realpathSync(decoder.decode(rootBytes).replace(/\n$/, ''));
  const directoryPath = path.resolve(workdir, directory);
  const relative = path.relative(root, directoryPath);
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep)) {
    throw new Error('Migration directory is outside the Git working tree.');
  }
  const parts = relative ? relative.split(path.sep) : [];
  if (parts.length > 128) throw new Error('Migration directory exceeds the 128-level path limit.');
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`Migration path is not a plain directory: ${JSON.stringify(part)}.`);
    }
  }

  const commit = git(root, ['rev-parse', '--verify', '--end-of-options', baseRef + '^{commit}'],
    `Invalid or unavailable baseline ref ${JSON.stringify(baseRef)}; fetch its history before checking.`)
    .toString('ascii').trim();
  if (!OID.test(commit)) throw new Error('Git did not return a valid baseline commit ID.');

  let tree = commit;
  for (const part of parts) {
    const entries = treeEntries(root, tree, part);
    if (!entries.length) return { commit, files: [] };
    const [entry] = entries;
    if (entries.length !== 1 || entry.name !== part || entry.mode !== '040000' || entry.type !== 'tree') {
      throw new Error(`Baseline path is not a plain directory: ${JSON.stringify(part)} (file, symlink or submodule).`);
    }
    tree = entry.oid;
  }

  const files = [];
  let total = 0;
  for (const entry of treeEntries(root, tree)) {
    if (entry.mode === '120000' || entry.mode === '160000') {
      throw new Error(`Symlink or submodule not allowed in baseline migration directory: ${JSON.stringify(entry.name)}.`);
    }
    if (entry.type === 'tree' || !/\.sql$/i.test(entry.name)) continue;
    if (!['100644', '100755'].includes(entry.mode) || entry.type !== 'blob' || !Number.isSafeInteger(entry.size)) {
      throw new Error(`Unsupported baseline SQL entry: ${JSON.stringify(entry.name)}.`);
    }
    total += entry.size;
    if (entry.size > BLOB_LIMIT || total > TOTAL_LIMIT || files.length >= FILE_LIMIT) {
      throw new Error('Baseline exceeds the limit of 8 MiB per SQL file, 64 MiB total, or 1024 SQL files.');
    }
    const blob = git(root, ['cat-file', 'blob', entry.oid], 'Cannot read a baseline SQL blob.', BLOB_LIMIT);
    if (blob.length !== entry.size) throw new Error('Incomplete baseline SQL blob.');
    files.push({ name: entry.name, sha256: createHash('sha256').update(blob).digest('hex') });
  }
  return { commit, files };
}
