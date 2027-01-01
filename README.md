# Migration Guard for Supabase

![Migration Guard. The proposed branch preserves the base migrations and appends a new one.](assets/header.svg)

**Catch rewritten migration history before a pull request merges.** A SQL linter can tell you whether a statement parses. It won't tell you that someone edited last Thursday's migration instead of adding a new one. Migration Guard compares the files on your branch with a Git commit you trust.

**Node.js 20+ · Zero package dependencies · No database connection, credentials or SQL execution.**

[Try it locally](#try-it-locally) · [Use in a pull request](#use-in-a-pull-request) · [What it checks](#what-it-checks) · [Limits](#what-it-cannot-tell-you)

## Try it locally

After cloning this repository, run these from its root. No install or Supabase project is needed:

```sh
node bin/migration-guard.mjs --dir examples/migrations
# PASS: 2 SQL files; 0 findings.

node bin/migration-guard.mjs --dir examples/duplicate --format json
# Two filenames claim the same version. Exit: 1.
```

To check **your own project**, run the CLI from your project's working directory. Replace the path below with the location of your cloned copy of this tool:

```sh
node /path/to/supabase-migration-guard/bin/migration-guard.mjs --base origin/main
```

This checks `supabase/migrations` against your local Git ref `origin/main`. Make sure the ref is present and up to date, or use a known commit SHA. Omit `--base` to check only the current filenames, timestamps, layout and contents.

## What it checks

| In the proposed directory | Compared with a Git baseline |
| --- | --- |
| Flat SQL migration files named `YYYYMMDDHHmmss_description.sql` | Each baseline migration keeps its path and SHA-256 digest of the original bytes. |
| A real UTC calendar date and time, and only one file per version | Deletions are reported. Renaming a file does not erase the old path from history. |
| Files contain more than whitespace; nested SQL and symlinks are rejected | New versions must be later than the latest version in the baseline. |

**Example:** suppose `main` ends at `20260116123000_add_unit.sql`. Correct a column name by appending `20260117100000_fix_unit_name.sql` on your branch. Editing the existing file instead produces `MODIFIED_MIGRATION`; adding a file dated January 15 produces `BACKDATED_MIGRATION`. Even a line-ending-only change changes the digest.

## Use in a pull request

Copy the [example workflow](examples/pull-request.yml) into your project at `.github/workflows/migration-guard.yml`. Replace its guard revision placeholder with a **reviewed full commit SHA** from this repository. The example grants read-only repository access, checks out full history and compares the proposed files against `github.event.pull_request.base.sha`. The action does not need Supabase secrets.

| Action input | CLI equivalent | Default |
| --- | --- | --- |
| `migrations-dir` | `--dir <path>` | `supabase/migrations` |
| `base-ref` | `--base <git-ref>` | No history comparison |
| `format` | `--format text\|json` | `text` |

Git is required for `--base`. Fetch the base revision in shallow checkouts; an unavailable revision is an error, not a clean result. Use `--format json` when another tool consumes the findings.

| Exit | Meaning | Next step |
| --- | --- | --- |
| `0` | All requested checks passed | Continue with your SQL tests. |
| `1` | Migration policy findings | Review the named files. Preserve old versions and append a correction when needed. |
| `2` | Invalid arguments or the check could not run | Check the path, Git ref and error message; do not treat it as a pass. |

## What it cannot tell you

A Git baseline is **not the Supabase deployment ledger**. This tool cannot tell which migrations ran in production, whether SQL is valid, whether a rollback is safe, or whether a schema change preserves data. A nonempty comment-only file is not proof of executable SQL. Pair this check with SQL review and migration tests against a disposable database.

For predictable CI runs the scanner has bounded inputs: 8 MiB per SQL file, 64 MiB total SQL content, 1,024 top-level SQL files and 10,000 filesystem entries. Exceeding a limit stops the check rather than silently skipping files.

## Project

[Examples](examples/README.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE)
