# Security policy

## Reporting a vulnerability

Please report it privately. Do not open a public issue or pull request.

- Email **support@symplax.com** with the subject "Security", or
- Use **Report a vulnerability** on the Security tab of this repository.

Include what you found, where (the page, route or file), how to reproduce it, and what an attacker could do with it. A short proof of concept helps. Please do not send real customer data.

We will confirm we received your report, tell you what we decide, and credit you in the fix unless you would rather stay anonymous. We ask that you give us reasonable time to fix the problem before you share it.

## What is in scope

- Symplax Self-Hosted: the API, the dashboard, the installer, the backup and restore code.
- The agent that runs on connected servers.
- Symplax Cloud, through a test account you created yourself.

Findings we especially want: getting at another account's servers, apps, secrets or backups, an action that skips a permission check, running commands on a server you do not own, and anything that exposes a database to the public internet by mistake.

## Please do not

- Test against other people's installs or accounts, or against production data on Symplax Cloud. Install Symplax Self-Hosted on a server of your own and test there.
- Read, change or keep data that is not yours.
- Run denial-of-service tests or send large volumes of automated traffic.
- Use social engineering, phishing or physical attacks against anyone.

If you stay within this, we will treat your report as made in good faith and will not pursue action against you.

## Supported versions

Fixes go into the latest self-hosted release and into Symplax Cloud. A self-hosted admin installs a fix from Settings, then Updates, or by running the installer again. Older versions do not get their own fixes, so keep installs current.
