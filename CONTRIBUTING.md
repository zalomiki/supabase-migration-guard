# Contributing

Migration Guard checks the file history around SQL migrations. Keep that contract small: no database credentials, no network calls during a check and no runtime package dependencies.

## Make a change

1. Use Node.js 20 or newer. Install Git if you're working on baseline comparisons.
2. Add a focused regression test first. For example, a test of duplicate versions needs two files in a temporary directory, not an entire application. Use invented filenames, schemas and data.
3. Run `node --test` from the repository root. Also try the passing and failing [CLI examples](examples/README.md).
4. In your pull request, show the behavior before and after the change. If a finding code, command-line flag, action input or exit code changed, document it and explain the compatibility impact.

For baseline tests, create a temporary Git repository with its own local author identity. Do not rely on the current time, a deployed database or the contributor's global Git settings. Prefer fixtures small enough to read in the test itself.

## Report a bug

Include the Node and Git versions, command, expected and actual exit codes, and the smallest synthetic migration directory that demonstrates the issue. For a history-related finding, explain which files belong to the base commit and which ones changed. Do not attach application dumps, secrets or production SQL. For security concerns, follow [the private reporting guidance](SECURITY.md).
