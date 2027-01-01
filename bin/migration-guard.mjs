#!/usr/bin/env node
import { checkMigrations } from '../src/check.mjs';

const help = `Usage: migration-guard [--dir <path>] [--base <git-ref>] [--format text|json]

Check local SQL migration files without connecting to a database.
  --dir      Directory inside the current working tree (default: supabase/migrations)
  --base     Compare against a local Git commit or ref; needs local Git history
  --format   Output format (default: text)
  --help     Print this help
  --version  Print version
Exit status: 0 clean, 1 findings, 2 invalid usage or operational error.`;

function parse(args) {
  const opts = { format: 'text' };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const equal = arg.indexOf('=');
    const key = equal < 0 ? arg : arg.slice(0, equal);
    if (!['--dir', '--base', '--format'].includes(key)) throw new Error('Unknown option: ' + JSON.stringify(arg));
    if (seen.has(key)) throw new Error('Duplicate option: ' + key);
    seen.add(key);
    const val = equal < 0 ? args[++i] : arg.slice(equal + 1);
    if (!val || !val.trim() || (equal < 0 && val.startsWith('--'))) throw new Error('Missing value for ' + key);
    if (key === '--dir') opts.directory = val;
    if (key === '--base') opts.baseRef = val;
    if (key === '--format') {
      if (!['text', 'json'].includes(val)) throw new Error('--format must be text or json.');
      opts.format = val;
    }
  }
  return opts;
}

function main(args) {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    console.log(help);
    return 0;
  }
  if (args.length === 1 && args[0] === '--version') {
    console.log('0.1.0');
    return 0;
  }
  const { format, ...opts } = parse(args);
  const result = checkMigrations(opts);
  if (format === 'json') {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const { code, file, message, related } of result.findings) {
      console.log(code + ' ' + JSON.stringify(file) + ': ' + message + (related ? ' (' + JSON.stringify(related) + ')' : ''));
    }
    const base = result.baseline ? ' against ' + result.baseline.commit.slice(0, 12) : '';
    console.log((result.ok ? 'PASS' : 'FAIL') + ': ' + result.files.length + ' SQL files; ' + result.findings.length + ' findings' + base + '.');
  }
  return result.ok ? 0 : 1;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error('migration-guard: ' + message.replace(/[\x00-\x1f\x7f]/gu, ' '));
  process.exitCode = 2;
}
