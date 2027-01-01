# Try the guard

From the root of this repository, with Node.js 20 or later:

| What the directory contains | Command | Expected exit |
|---|---|---|
| Two migrations with distinct timestamps | `node bin/migration-guard.mjs --dir examples/migrations` | `0` |
| Two different migrations sharing a timestamp | `node bin/migration-guard.mjs --dir examples/duplicate --format json` | `1` |

These are synthetic fixtures. You do not need Supabase credentials; the guard reads the files and never runs their SQL.

## Install in another project's pull requests

1. Copy [pull-request.yml](./pull-request.yml) to `.github/workflows/migration-guard.yml` in the project containing your migrations.
2. Replace `REPLACE_WITH_REVIEWED_COMMIT_SHA` with the full commit SHA of a published copy of the action you have reviewed. If using a fork, change the owner and repository too. The template intentionally does not track a moving branch or assume a release tag.
3. Set `migrations-dir` to your SQL directory. The default is `supabase/migrations`.

The workflow checks the proposed merge against the base SHA supplied by GitHub. It fetches full history so Git can resolve that commit even in pull requests with multiple commits. It requests read-only repository access. The guard step needs Node.js 20+, Bash, and Git on the runner; it does not install dependencies, call the network, or connect to a database.
