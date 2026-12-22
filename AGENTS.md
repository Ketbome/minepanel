# AGENTS.md - Minepanel (root)

## Project Purpose

Minepanel is a web control panel to create and operate Minecraft servers (Java and Bedrock) with Docker.

- Backend: NestJS API for orchestration, auth, files, and runtime control.
- Frontend: Next.js dashboard for server management.
- Docs: VitePress documentation for users and contributors.

## Architecture

```txt
minepanel/
|- backend/      NestJS API (read backend/AGENTS.md first)
|- frontend/     Next.js app (read frontend/AGENTS.md first)
|- doc/          VitePress documentation
|- servers/      Runtime server data (gitignored)
|  |- servers.json      Derived index of all servers (cache, rebuildable)
|  |- <id>/server.json  Source of truth for one server's config
|  |- <id>/docker-compose.yml  Generated from server.json
|- data/         SQLite data (gitignored)
|- pnpm-workspace.yaml
|- docker-compose.yml
|- docker-compose.development.yml
|- docker-compose.test.yml
|- .env.example
|- config.json
```

Main flow: UI -> API -> `server.json` -> compose generation -> `docker compose up/down`
-> status/logs/commands.

The edge proxy is also a panel-managed compose project, not a service in the root compose
file: mc-router in `data/proxy/` or Velocity in `data/velocity/` (never both; they share the
public port). Velocity members opt in per server and must be Paper-family 1.19+
(`backend/src/proxy/velocity-backend.ts`, duplicated in the frontend).

API tokens (`mp_…`, `backend/src/auth/api-tokens.service.ts`) let scripts and the MCP endpoint
(`POST /mcp`, `backend/src/mcp/`) act as a user, narrowed to the token's scope on every request.
Creating them needs the admin-granted `useApiTokens` permission. See `backend/AGENTS.md`.

## Key Commands

The repo is a pnpm workspace (`pnpm-workspace.yaml`: `backend`, `frontend`, `doc`). `doc/`
is built by Cloudflare Workers Builds from its own directory; it keeps `doc/package-lock.json`
so an npm-based build still works, and its overrides (`vite`, `lodash-es`) are mirrored in the root
`pnpm.overrides` (pnpm ignores overrides declared in non-root packages). Node 24+, pnpm 10 via corepack.
Filter packages by path (`--filter ./backend`), never by name: the frontend package is
named `minepanel`, and a name filter that matches nothing exits 0 without running anything.

```bash
# root
pnpm install        # installs both apps and the git hooks
pnpm verify         # lint + typecheck + tests (same gate as pre-push and CI)
pnpm lint
pnpm typecheck
pnpm test           # backend jest with a 90% coverage threshold
pnpm lint:fix       # the only script that rewrites files

# backend
pnpm dev:backend            # = pnpm --filter ./backend start:dev
pnpm --filter ./backend build
pnpm --filter ./backend test

# frontend
pnpm dev:frontend           # = pnpm --filter ./frontend dev
pnpm --filter ./frontend build
pnpm --filter ./frontend lint

# docs
pnpm docs:dev               # = pnpm --filter ./doc docs:dev
pnpm docs:build

# docker stack
docker compose up -d
docker compose -f docker-compose.development.yml up --build
docker compose -f docker-compose.test.yml up -d

# smoke test: a backend image against real Docker and a real Minecraft server (~2-6 min)
docker build -f backend/Dockerfile -t minepanel-backend:smoke .
scripts/smoke-test.sh minepanel-backend:smoke
```

## Verification Gate

`pnpm verify` (lint + typecheck + backend tests, ~30s) is the single gate. It runs:

- on every `git push`, via `.husky/pre-push`
- in CI (`.github/workflows/ci.yml`, on every branch push; it additionally builds both apps)

Docker images are only published by `docker-publish.yml` after a green CI run
(`workflow_run`), so a red `main` never ships `latest`. Every release rebuilds all three
production images (the backend bakes `APP_VERSION`, which must match the tag) and the tag is
only created once all three are pushed. The same workflow pushes `.github/dockerhub/README.md`
as the Docker Hub overview of the three public images.

Every image is built once per architecture on a runner of that architecture (`ubuntu-latest`
for amd64, `ubuntu-24.04-arm` for arm64), pushed by digest, and the `merge` job stitches the
digests into the multi-arch tag with `docker buildx imagetools create`. Never reach for QEMU
here: emulating arm64 ran node under emulation, where `pnpm install` hung for the whole job
timeout. Cross-compiling the whole builder is not a substitute either -- `sharp` resolves
`@img/sharp-linuxmusl-<arch>` at install time and the Next standalone trace carries that
binary into the image, so the install must run on the target architecture.

Security checks live outside `pnpm verify`, in CI and the publish workflow:

- `ci.yml` job `security`: actionlint, zizmor (fails on high) and hadolint (fails on error) on
  every push and PR; `dependency-review` fails a PR whose new or changed dependencies carry a
  high/critical advisory or a license outside the allow-list. Both are part of `ci-status`.
- `docker-publish.yml` `build`: Trivy fails on a fixable CRITICAL before `merge`, so a vulnerable
  image is never tagged; it also attests a CycloneDX SBOM per arch digest, and `merge` attests
  build provenance on the multi-arch digest (`actions/attest`, Sigstore).
- `security-scan.yml`: weekly Trivy over the three `latest` images, report only.

Every report also lands in the Security tab. Exceptions go in the repo with a reason:
`.trivyignore.yaml` (with `expired_at`), `.hadolint.yaml`, and inline `# zizmor: ignore[rule]`
comments. Runtime images ship only `node`: npm, npx, corepack and yarn are removed there, so
never call them from runtime code or entrypoints.

The `git push` half only works once husky has claimed the hooks. Any `pnpm install` (root or
inside `backend/`/`frontend/`) runs the root `prepare` script that does it; the repo `.npmrc`
sets `ignore-scripts=false` so a user-level `ignore-scripts=true` cannot silently skip it.
Check with `git config core.hooksPath` (expected `.husky/_`). An empty value means the local
gate is inert and only CI is catching things.

`pnpm test` enforces `coverageThreshold` in `backend/package.json` (90% lines/statements/
functions). Adding code without tests fails the gate; keep the threshold, add tests.

`pnpm lint` only checks; `pnpm lint:fix` is the one that rewrites files and is what
`lint-staged` runs on `git commit`. Keep them separate: a gate that silently fixes what it is
meant to catch is not a gate.

Never use `--no-verify` on `git commit` / `git push`. Fix what `pnpm verify` reports instead.

Unit tests mock Docker, Compose and RCON. The CI job `smoke` (`scripts/smoke-test.sh`) covers the
real path on every backend change: it builds the backend image and drives one Vanilla server
through create, start, RCON `list`, graceful stop (status `stopped`, `world/level.dat` present), a backend restart and delete.
It is part of `ci-status`. Changes to lifecycle, compose generation, RCON or Docker access must
keep it green; run it locally before pushing them. A failed download (itzg image, Mojang jar)
is the only expected flake: rerun the job.

Docker images build from the repo root (`docker build -f backend/Dockerfile .`): the pnpm
lockfile lives there. `backend/Dockerfile` uses `pnpm deploy --legacy` to produce a flat
production tree, and `frontend/Dockerfile` copies the Next standalone output.

## Code Patterns

- Naming: files `kebab-case`, classes `PascalCase`, functions/variables `camelCase`.
- Comments: only for non-obvious decisions.
- Scope: make minimal, task-focused changes; no unrelated refactors.
- Commits: `type(scope): short description`.

Monitoring uses `backend/src/metrics/monitoring.service.ts`: native NeoForge tick measurements
for CurseForge/NeoForge, with spark support on other compatible Java servers. Keep the
estimated native TPS distinct from spark measurements; unavailable metrics stay null.

## Critical Files

- `AGENTS.md`
- `Readme.md`
- `LICENSE` (AGPL-3.0-only), `TRADEMARK.md`
- `.env.example`
- `pnpm-workspace.yaml` / `.npmrc`
- `docker-compose.yml`
- `docker-compose.development.yml`
- `docker-compose.test.yml`
- `config.json`
- `backend/src/config.ts`
- `backend/src/server-management/strategies/server-strategy.factory.ts`
- `frontend/src/services/axios.service.ts`

## Agent-Specific Instructions

- Before changing code, read the module file: `backend/AGENTS.md` or `frontend/AGENTS.md`.
- If behavior, endpoints, env vars, or user flow changes, update `doc/`.
- Do not touch `servers/` or `data/` unless explicitly requested.
- Do not add dependencies or scripts unless directly required.
- Do not edit autogenerated base UI components in `frontend/src/components/ui/*` unless explicitly requested.
- Keep Java/Bedrock compatibility for provisioning, networking, and command execution changes.
- `server.json` is the source of truth for server config; generated `docker-compose.yml`
  files must never be parsed to read it back.

## Required AGENTS.md Content

Every AGENTS file in this repo must include:

- Project purpose
- Architecture
- Key commands
- Code patterns
- Critical files
- Specific agent instructions
- Context Maintenance Rule

## Writing Tips (Mandatory)

- Be specific: "use comments only for complex logic" is better than "comment well".
- Reference key files directly to reduce search overhead.
- Keep only relevant context; avoid noise.
- Iterate when recurring mistakes appear.

## Context Maintenance (Golden Rule)

The agent must keep `AGENTS.md` and `README.md` updated whenever workflow, architecture, commands, or conventions change.

Player activity lives in `backend/src/player-activity/` and is the only session store: the
opt-in activity log (`backend/src/activity/`) adds events, inventory snapshots and per-session
stat deltas to those sessions, never sessions of its own. It shows in the Players tab.
Session history comes from bounded Docker join/leave logs and SQLite cursors, not browser
polling or `server.json`. Unknown intervals must not be counted as playtime; Java saved-world
statistics are separate from recorded session totals.

Notifications use `backend/src/notifications/notifications.service.ts` for Discord, email,
Telegram, ntfy and Slack delivery. Email/Telegram destinations and event switches are instance-wide,
admin-only integration settings; the legacy first configured Discord webhook is preserved.
Keep Telegram tokens encrypted and write-only, and provider failures isolated.

Opt-in disk/backup notification probes run once a minute in `backend/src/notifications/notification-monitor.service.ts`. Recovery requires an observed incident and a valid healthy reading; raw backup logs must never be forwarded.

Account email and notifications share the `AuthMailService` exported by `SettingsModule`; do not redeclare it in consumer modules. Resolve backup targets through Compose service IDs and keep empty-sample/decryption failures isolated from other notifications.
The Java Commands tab uses `frontend/src/components/molecules/commands/command-workbench.tsx`
for presets and keyboard input. `useServerCommands.tsx` retains at most 50 command/reply
pairs in memory; history is local to the open tab and clears on server changes. Preset
and history selection only prepare a command; execution requires Send or Enter.

Season themes (browser clock): Halloween from October 1 to November 1, Christmas from
December 1 to January 6, with an Advent phase (December 1-27, the tree shows the day) and a New
Year phase (December 28 - January 5, fireworks instead of the snowstorm), and Easter from Palm
Sunday to the Sunday after Easter (computed; the sidebar bunny starts an egg hunt, one egg per
page, kept in localStorage per year), and the May party (May 13-19 Minecraft's birthday cake,
May 20-26 Minepanel's anniversary logo in a party hat; confetti on a poke). `?halloween=1`,
`?christmas=1`, `?easter=1` or `?party=1` forces one any day and `?season-date=YYYY-MM-DD` pretends today is that day. The
dates live only in `scripts/season-art/calendar.mjs` (tested by `calendar.test.mjs` in
`pnpm test`), which `node scripts/season-art.mjs` copies to `frontend/src/lib/season-calendar.js`
and `doc/.vitepress/theme/season/calendar.js`; the test fails if a copy drifts. The per-browser
toggle lives in `frontend/src/lib/store/season-store.ts` and `doc/.vitepress/theme/season/season.js`;
app code imports only the wrappers in `frontend/src/components/organisms/season/` (one `PARTS` map
per season) and `doc/.vitepress/theme/season/SeasonGate.vue`, and each season has its own folder in
both apps (`halloween/`, `christmas/`, `easter/`, `party/`). Their voxel art is generated by the same script (engine in
`scripts/season-art/engine.mjs`, one models file per season) into an `art.json` committed in both
apps (the docs build cannot read outside `doc/`); edit the models and the calendar, never the
generated files. The canvas effects (snowstorm, aurora, fireworks, confetti) are plain JS in
`scripts/season-art/fx/`, copied by that script to `frontend/src/lib/season-fx/` and
`doc/.vitepress/theme/season/fx/` under the same drift test; each one handles reduced motion itself. Everything loads lazily, so out of season it costs one
store check. A season's token recolor applies only in the dark theme (`:root[data-season='…']:not(.light)`);
in Light the art and eggs stay. Easter eggs only start on a user action, never on their own, and
`NEXT_PUBLIC_SEASONAL_THEME=false` turns every season off.

Java restic restores use a stopped server, verified staging data and a retained copy of the previous mc-data directory. Use the full server-scoped snapshot ID. Coordinate file mutations with the restore and verify the publication journal before rotating the rollback copy.
