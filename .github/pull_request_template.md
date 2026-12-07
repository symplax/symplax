## What changed and why

<!-- The behavior change, in a few lines. Link the issue if there is one. -->

## Affects

- [ ] Symplax Cloud
- [ ] Symplax Self-Hosted

## How you tested it

<!-- Commands you ran, and what you tried by hand. Screenshots for anything visual, with secrets removed. -->

## Checklist

- [ ] `npx tsc --noEmit` and `npm run lint:imports` pass (dashboard changes)
- [ ] `cd server && npm run build` passes, and the tests for what I changed pass (API changes)
- [ ] New behavior has a test
- [ ] New environment variables are in `.env.example` or `server/.env.example`
- [ ] Database changes are additive, and no applied migration was edited
- [ ] Agent changes: `VERSION` is bumped and `tests/agent-template.test.ts` passes
- [ ] Installer changes: I ran `python3 selfhost/make-installer.py` and committed `selfhost/get.sh` and `public/install.sh`
- [ ] Every commit is signed off (`git commit -s`)
- [ ] No secrets, customer data or generated build output in the diff or the screenshots
