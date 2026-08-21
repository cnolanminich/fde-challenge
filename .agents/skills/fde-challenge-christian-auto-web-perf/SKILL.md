---
name: fde-challenge-christian-auto-web-perf
description: Run controlled runtime A/B experiments for cnolanminich/fde-challenge on its linked Vercel project using verified project commands and routes.
---

# fde-challenge-christian runtime A/B

Use with `run-website-performance-ab`. Verified facts:

- Repository/default/base: `cnolanminich/fde-challenge` / `main` / `main`
- Vercel project/team: `fde-challenge-christian` (`prj_ZO3vfRQyiaADeernfpcqmsApUGQ1`) / `christianminich-2425s-projects`
- App root/package manager: `.` / `pnpm`
- Flag module/artifacts: `lib/flags.ts` / `artifacts/auto-web-perf`
- Install/build/type-check: `pnpm install --frozen-lockfile` / `pnpm build` / `pnpm exec tsc --noEmit`
- Lint/unit/e2e: `pnpm lint` / `echo "no automated test suite defined in package.json"` / `echo "no e2e suite defined in package.json"`
- Control/candidate: `/` / `/`
- Flag convention: `Vercel Flags SDK string flags named auto-web-perf-experiment-<n>-<slug>, exported from lib/flags.ts, paused on "control" in every environment; runtime-only variants read the flag in app/page.tsx, build-level changes use matched-deployment branches instead.`

Discover one hypothesis, implement the smallest flagged candidate, test both variants, push an agent branch, wait for Vercel Preview, run the generic runtime comparison, and store raw/normalized evidence plus the decision under the artifact directory. Keep all flag environments paused on `control`. Credentials are runtime-only and must never enter files, output, artifacts, or commits.
