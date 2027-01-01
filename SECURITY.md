# Security

## Report privately

If you find a security issue in Migration Guard itself, please do not post confidential details in a public issue or pull request. Use GitHub's **Security → Report a vulnerability** on this repository if the button is available. If private reporting is unavailable, ask the maintainer for a private reporting channel without posting the details.

An affected commit SHA, Node/Git versions, a brief description of impact and a minimal *synthetic* file layout are useful. Never send live credentials, database contents, private migration files or production logs.

## Trust boundaries

- The CLI reads local migration files. With a baseline, it also reads Git history. It does not execute migrations or connect to a database.
- Select a base commit that your team trusts. A clean comparison against an arbitrary branch does not establish that its contents are safe.
- In CI, grant read-only permissions, pin third-party actions to reviewed commit SHAs and do not expose deployment secrets to untrusted pull requests.
- A clean result covers only the documented file-level checks. Review and test SQL separately before applying it.
