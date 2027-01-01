# Marketing screenshots

Regenerates the console screenshots shown on capgo.app ([Cap-go/website](https://github.com/Cap-go/website), `apps/web/public/landing-demos/`).

```bash
bun run db:up -- --auth && bun run db:provision && bun run backend:workers   # keep running
bun run serve:worktree        # keep running; note the port if it is not 5173
WEBSITE_DIR=../website BASE_URL=http://localhost:5173 bun run screenshots:marketing
```

- `bun run screenshots:marketing -- console-` captures only shots whose name starts with `console-`.
- `--videos` also records the looping videos (`video-*` flows in `videos.ts`): mp4 + webm + webp poster per flow. Needs `ffmpeg` with libx264 and libvpx.
- `--no-seed` skips `seed.sql` when the demo data is already in place.
- Without `WEBSITE_DIR`, webp files land in `.context/marketing-screenshots/webp/`.

## Weekly refresh

`.github/workflows/marketing_screenshots.yml` runs every Monday (or on demand from the Actions tab) against a production build of the frontend. Using the `PERSONAL_ACCESS_TOKEN` secret (needs push + pull request access to Cap-go/website) it opens or updates a `chore/refresh-console-screenshots` PR there. When no image looks different, it makes no commit and no PR.

Any branch other than `main`, a missing secret, or the `dry_run` input makes it a dry run: it captures twice, fails if the second capture changed anything, lists what would be committed, and uploads the captures as an artifact.

## Why an unchanged UI gives no commit

- `clock.ts` fixes the date (`DEMO_NOW`) for the browser, the mocked data, and the seeded rows. Move it forward by hand when the dates look old; it must stay in the past.
- `compare.ts` compares decoded pixels in 16px tiles. A file is replaced only when a tile clearly differs, so compression noise is ignored and one changed digit is not.
- A video is compared frame by frame where the picture stands still. Its mp4, webm, and poster are always replaced together.

The images on the website come from the Linux runner. Other systems render text differently, so a local run with `WEBSITE_DIR` replaces every file.

## What it does

1. `seed.sql` rewrites the `com.demo.app` seed app into a coherent demo: versions 4.7.2 to 4.8.2-beta.1 with native packages, a 25% rollout with auto-pause on production, and 30 days of native builds. It only runs against a local database.
2. `mocks.ts` serves the analytics-backed endpoints (stats, notifications, devices, API keys, webhooks, npm versions) and the team/audit RPCs from `fixtures.ts`, and patches the org to look hardened (2FA, password policy) without locking the seed login.
3. `capture.ts` logs in as the seed user, captures every entry in `shots.ts` in dark mode at 2x, swaps seed emails for neutral demo identities, and encodes the configured webp crops.

All data is fake. Teammates use `@example.com` addresses. Never point this at a real account.

When a page layout changes, adjust its `prepare` step or crop in `shots.ts`, rerun, and check the raw captures in `.context/marketing-screenshots/png/` before opening the website PR.
