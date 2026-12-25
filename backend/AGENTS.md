# AGENTS.md - Backend

## Project Purpose

Minepanel backend is a NestJS API that manages Minecraft server lifecycle and runtime operations through Docker.

- Creates and updates per-server `docker-compose.yml` files.
- Starts, stops, and inspects containers.
- Handles auth, file management, worlds, proxy config, monitoring, and integrations.
- Supports Java and Bedrock with strategy-based behavior.

## Architecture

```txt
backend/src/
|- main.ts
|- app.module.ts
|- config.ts
|- auth/                    Global JWT guard, public auth endpoints, cookie session flow, API tokens (mp_)
|  |- oidc/                 OpenID Connect SSO (provider-agnostic) -> issues Minepanel session
|- server-management/       Runtime control, status, logs, commands
|  |- strategies/           Java/Bedrock strategy pattern
|- docker-compose/          Compose generation and server config persistence
|- files/                   File browser API over server directories; chunked uploads staged in
|                           servers/.upload-sessions (upload-sessions.service.ts). `.velocity` is the
|                           admin-only Velocity folder: velocity.toml read-only, forwarding.secret hidden
|- world-discovery/         World import/discovery into global world library
|- proxy/                   Edge proxy: mc-router (routes.json) or Velocity (velocity.toml,
|                           paper-global.yml forwarding on member servers)
|- modpacks/                Per-server modpack files (.zip/.mrpack) under servers/<id>/modpacks
|- system-monitoring/       Host metrics
|- metrics/                 Per-server live resources/ticks and 7-day history (1-min sampler); `uptime_intervals` (up/unplanned-down state intervals, 30 days, hourly pruning; planned and clean auto-stops excluded) feeds `GET /metrics/:id/uptime`
|- log-presets/             Saved Logs-tab filters, per user and server (`/log-presets`)
|- notifications/           Discord/SMTP/Telegram/ntfy/Slack fan-out; admin-only instance channel settings
|- alerts/                  Per-server alerts (down / crash loop / high CPU / high RAM), fed by the metrics sampler
|- player-activity/         Player sessions from Docker join/leave logs (Java + Bedrock); the only session store
|- players/                 Read-only player data from Java world files (NBT via prismarine-nbt, stats, advancements)
|                           + public `GET /item-textures/:version/:item` (cached vanilla PNGs, see item-textures.service.ts)
|- activity/                Opt-in activity log: tails logs/latest.log into events and inventory snapshots
|- achievements/            Per-user End Portal easter egg advancements (fixed key list, idempotent unlock)
|- scheduled-tasks/         Auto-restart and scheduled commands (fixed interval or cron expression via cron-parser)
|- users/                   User and settings persistence
|- settings/                Global (instance-wide) integration settings: SMTP/OIDC in DB
|- common/crypto/           Secret encryption at rest (AES-GCM, key derived from JWT_SECRET)
|- common/fs/               `assertContained`: symlink-safe containment for paths under mc-data
|- common/docker/           Docker Engine API client (`docker-api.ts`), own container id, host context
|- mcp/                     MCP endpoint (POST /mcp): tools are loopback REST calls with the caller's token
|- database/                TypeORM/better-sqlite3 setup
```

API tokens and actor loading:

- Controllers load the actor with `usersService.getRequestUser(req.user)`, never
  `getRequiredUserById(req.user.userId)`. For an `mp_` token it returns an in-memory copy
  narrowed to the token's scope (permissions AND, servers ∩, `ADMIN` only for admin tokens of
  admins); never save it. A controller that loads the stored user directly lets tokens exceed
  their scope.
- `JwtAuthGuard` resolves `mp_` bearers through `ApiTokensService` (looked up with `ModuleRef`,
  since `@UseGuards(JwtAuthGuard)` instantiates it in modules without AuthModule). Read-only
  tokens get `403` on non-GET routes; `@SessionOnly()` routes reject tokens; `@TokenOnly()`
  routes (`/mcp`) reject cookies and JWTs. New routes that mint credentials or change accounts
  must be `@SessionOnly()`.
- `backend/src/mcp/`: every tool calls the REST API on `127.0.0.1:${PORT}${BASE_PATH}` with the
  caller's token, so authorization stays in the guard and controllers. `McpCatalogService`
  builds `list_endpoints` from Nest route metadata (skipping public, session-only, token-only,
  multipart, raw-response and streaming routes). Tool output is capped at 100 KB.
- Startup/crash diagnosis lives in `server-management/server-diagnostics.ts` (pure signatures) and
  `server-diagnostics.service.ts` (`GET /servers/:id/diagnosis`, log tail + newest crash report). The
  Logs tab and the MCP `diagnose_server`/`wait_for_server` tools both read that endpoint; the MCP adds
  agent-facing fixes. Add new signatures there, with a test from a real log line.

Integration settings & secrets:

- SMTP and OIDC are read via `InstanceSettingsService` (module `settings/`), which merges
  DB values over `.env` (DB wins). `auth-mail.service.ts` and `oidc.service.ts` consume it and
  re-read on change via `registerResetHandler`; do not read `config.get('smtp'|'oidc')` directly.
- Secrets (SMTP pass, OIDC client secret, CurseForge API key) are stored **encrypted** using
  `common/crypto/secret-cipher.ts` and are **write-only** over HTTP: responses expose booleans
  (`hasPassword`, `hasCfApiKey`, ...), never the value. The CurseForge key is decrypted only
  server-side (`SettingsService.getCfApiKey`) and injected into the generated compose plaintext
  so itzg reads it. Admin-only endpoints live in `users/controllers/integration-settings.controller.ts`.
- The Velocity forwarding secret and RCON password are minted by the panel on first use
  (`InstanceSettingsService.getVelocitySecrets`), stored encrypted and never returned over
  HTTP. The secret is written in plaintext only where it must be read: Velocity's
  `forwarding.secret` and each member's `paper-global.yml`. Since anyone operating a member
  can read it there, `velocityEnabled`/`velocityFallbackOrder` are in
  `ADMIN_ONLY_CONFIG_FIELDS` (`server-management.controller.ts`) and cloning drops them.

Primary runtime relationship:

- API reads/writes local paths under `/app/servers` inside the backend container.
- Docker mounts a host directory (or a named volume) into backend `/app/servers`.
- Generated server compose files must use host absolute paths for volume mounts, taken from
  `serversHostDir`, never rebuilt from `BASE_DIR`.

## Key Commands

```bash
pnpm start:dev
pnpm build
pnpm lint
pnpm test        # jest with a 90% coverage threshold (lines/statements/functions)
pnpm test:e2e
```

From repo root:

```bash
pnpm dev:backend
pnpm --filter ./backend test
```

Tests mock the process boundary (`fs-extra`, `node:child_process`, `axios`, repositories),
or use a temp dir under `os.tmpdir()` when the code under test is mostly filesystem
logic (`bedrock-addons`, `world-discovery`, `server-store`). New code needs tests that
keep the coverage threshold; dropping the threshold is not an option.

The backend compiles to CommonJS but Nest 12, `archiver` and other deps are ESM-only. Node
loads them via `require(esm)`; jest only does so with `--experimental-vm-modules`, which the
`test*` scripts set through `NODE_OPTIONS`. Run jest through those scripts, not bare `jest`.
TypeScript 6 always applies `esModuleInterop`: import `export =` modules as defaults
(`import AdmZip from 'adm-zip'`, `import cookieParser from 'cookie-parser'`). A namespace import of a
callable module compiles to a non-callable object, and tsc cannot catch it when the package has
no types (`cookie-parser` crashed `main.ts` at boot). Spy on a default import (`import os from 'node:os'`)
because `import * as` namespaces are non-configurable and `jest.spyOn` throws on them.

## Code Patterns

- Keep controllers thin; put behavior in services.
- Validate DTOs with `class-validator` and reject invalid shape early.
- Use Nest exceptions and `Logger`; do not return ad-hoc error objects.
- Keep naming consistent: files `kebab-case`, classes `PascalCase`, methods `camelCase`.
- Keep changes surgical: no unrelated refactors, imports, or formatting churn.

Server deletion uses `ServerManagementService.registerDeletionGuard` to quiesce metric
sampling and preset writes before database cleanup. Guards release in `finally`, including
failed deletions. Retain server.json/compose until cleanup commits so failed cleanup cannot
free the ID; invalidate and drain the current metrics pass before clearing availability.

Path and filesystem patterns (critical):

- `serversDir` is container-side path (`/app/servers`) from `backend/src/config.ts`.
- `serversHostDir` and `dataHostDir` are the host-side paths used in generated compose mounts.
  Each is auto-detected at startup from the `Source` of the panel's own mount for that
  destination (`docker inspect` on the own container, see `resolveHostPath` in `config.ts`);
  `${BASE_DIR}/servers` and `${BASE_DIR}/data` are only fallbacks (local dev / no Docker).
  A mismatch between env and detected path is logged.
- There is no `baseDir` any more, on purpose. Deriving one meant taking the *parent* of a
  mount source, which is only correct for binds: a named volume reports
  `/var/lib/docker/volumes/<name>/_data`, and the parent silently dropped `_data`. Resolve
  each destination from its own mount and never do arithmetic on a mount source.
- Sources are used verbatim. Docker Desktop rewrites bind sources (`/host_mnt/...` on macOS,
  `/run/desktop/mnt/host/...` on Windows) and the daemon resolves them back; reshaping them
  breaks that.
- The one exception is the volume subpath, which `docker inspect .Mounts` does not report:
  a mount with `volume: subpath:` still lists the volume root as its `Source`. `readOwnMounts`
  reads `.HostConfig.Mounts` in the same inspect and copies `VolumeOptions.Subpath` onto the
  mount so `resolveHostPath` can append it. Any new mount lookup must go through that helper.
- `mc-data` is writable by the game container, which can plant symlinks. Any backend read or
  write under it goes through `assertContained` (`common/fs/contained-path.ts`), which resolves
  links and rejects targets outside the given root. Pass `mc-data` itself as the root, never a
  subfolder such as `worlds`: the container can turn that subfolder into a link as well.
- Generated compose files are passed through `escapeComposeValues` before dumping, so no
  config value can interpolate the panel's environment; only admin compose snippets keep `${VAR}`.
- The own container id comes from `common/docker/own-container.ts` (`ownContainerIds`):
  `HOSTNAME` first, then the id in `/proc/self/mountinfo`. Watchtower recreates a container
  with the old hostname, so `HOSTNAME` alone names a container that no longer exists. Never
  call `docker inspect $HOSTNAME` directly; take the ids from that helper.
- `readOwnMounts` returns `[]` outside a container (local dev, `BASE_DIR` is right) and
  `undefined` inside one it could not inspect. The latter puts both `/app/servers` and
  `/app/data` in `unresolvedHostPaths`; `ServerManagementService.startServer`/`restartServer`
  and `ProxyRouterService.start` refuse to run against those. Any new code that writes a host
  path into a bind mount must check `unresolvedHostPaths` the same way.
- Never mix `serversDir` with the host dirs; they are not interchangeable.
- **`servers/<id>/server.json` is the source of truth for a server's config.**
  `docker-compose.yml` is generated output; never parse it to read config. Reads go
  through `ServerStoreService.readConfig`; a server with no `server.json` is imported
  from its compose file once (`importFromDockerCompose`) and never parsed again.
- The panel owns the container paths `/data`, `/modpacks` and the two world-library
  targets, and re-derives their host side from `serversHostDir` on every generation
  (`rebaseManagedVolume`). A stored absolute source for one of them is a leftover from
  an older host dir and is rewritten; a bind on any other target, or one pointing
  outside `servers/<id>/`, is left exactly as the operator configured it. Never store a
  generated absolute path as if it were config: it outlives the host dir it was written
  against, which is what broke named volumes in 1.12.0.
- `servers/servers.json` is a **derived index**, never authoritative. It exists so
  the dashboard list and the routes regeneration do not open every server. Treat it
  as a cache: reconcile against the folders, let `server.json` win, and never store
  derived state (`active`, `serverExists`) in it.
- Adding a config field means adding it to `ServerConfigDto` and to the compose
  generator. There is no reader to update: that is the point of `server.json`.
  The exception is an annotation the panel stores *about* a server without it
  reaching the container — `modNotes` and `modWatchTargetVersion` are the only
  ones today. Those still go in `ServerConfigDto`, so one file describes a server
  and `cloneServer` (which rebuilds from the config, never copies the folder)
  carries them; they just have no compose output. Do not add a sidecar file for
  this: a second per-server file is one more thing every copy/export path has to
  remember, and it silently does not survive a clone.
- Writing a *subset* of a server's config goes through
  `ServerStoreService.updateConfig(id, mutate)`, never a read-modify-write of your
  own. Every `server.json` write — full or partial — queues on a per-server chain,
  so a read-modify-write cannot interleave with a full save. It also writes without
  regenerating the compose file, which is what makes it safe while a server is
  running: `DockerComposeService.updateServerConfig` regenerates, and regeneration
  re-runs `ensurePortAvailable`, so it can move a live server's published port.
- A lock cannot save a field from the whole-form save. The panel submits the entire
  config it loaded, so a page opened before some other write lands will put its
  stale copy back — that write is complete and self-consistent, and only the caller
  knows it is out of date. A field edited outside the main form must therefore be
  **stripped from `PUT /servers/:id`** (see `updateServer`, which drops `modNotes`
  and `modWatchTargetVersion`); `updateServerConfig` merges over a fresh read, so
  what is on disk then survives.
- `server.json` is written temp-then-`rename(2)`, with the temp file fsynced before
  the rename and the directory fsynced after. Do not reach for `fs.move` here: with
  `overwrite` it unlinks the destination first, leaving a window with no config at
  all. That matters more than it looks — `readConfig` cannot tell an empty
  `server.json` from a server that never had one, so the caller re-imports from the
  generated `docker-compose.yml` and silently drops everything compose does not
  round-trip.
- `composeSnippets` (`ServerConfigDto`) is raw compose YAML merged into the generated
  document by `applyComposeSnippets` (`src/common/compose/compose-snippets.ts`) as the last
  step of `generateDockerComposeFile`. It is structural (parsed and deep-merged), never text
  concatenation, so it cannot emit duplicate keys. It is admin-only in both
  `ADMIN_ONLY_*` lists in the controller, since it can mount host paths or add privileged
  services, and the controller validates it on create/update so a bad snippet is rejected
  at save rather than at start.
- Per-server canonical layout is:
  - `/app/servers/<serverId>/server.json` (source of truth)
  - `/app/servers/<serverId>/docker-compose.yml` (generated)
  - `/app/servers/<serverId>/mc-data/`
  - `/app/servers/<serverId>/worlds/`
  - `/app/servers/<serverId>/modpacks/` (mounted read-only at `/modpacks`; `CF_MODPACK_ZIP` and local `.mrpack` paths point here)
  - `/app/servers/<serverId>/backups/` (if backup enabled, default location)
- Backup host mount is configurable: `BACKUP_BASE_DIR` (`backupBaseDir`) sets a global host base, and per-server `backupHostDir` overrides it. When set, the backup mount's host side can point outside `${BASE_DIR}` (e.g. a NAS); the backend's `fs.ensureDir` for it is best-effort (Docker creates the bind source if unreachable). See `resolveBackupsHostPath`/`parseBackupHostDir` in `docker-compose.service.ts`.
- Global world library is reserved under `/app/servers/.world/worlds/`.
- Reserved/hidden folders must not be treated as server IDs.

## Critical Files

- `src/config.ts` - source of `serversDir`, `serversHostDir` and `dataHostDir` behavior.
- `src/main.ts` - CORS/cookies/bootstrap behavior. Responses are gzip-compressed (`compression`);
  `text/event-stream` is excluded because the middleware buffers it.
- `src/server-management/server-management.service.ts` - lifecycle, status, command execution, world selection.
  Container ids are cached per server (`containerIdCache`, 30s TTL) because every status,
  stats and logs poll needs one. Anything that recreates or removes a server's container
  must go through `execComposeCommand`, which drops the entry; an empty lookup is never kept.
  Inspect, stats, logs and exec go through the Engine API client (`src/common/docker/docker-api.ts`),
  never a spawned `docker` CLI: a process per poll was most of the panel's CPU. Only `docker compose`
  (client-side, no daemon API) and rare calls stay on the CLI; compose up/down never get a timeout.
  Status for many servers (`getServerStatuses`, behind `all-status` and the resources view) comes
  from one `docker.listContainers()`, matched like `lookupContainerId` (compose project `mc` service,
  else the exact container name); it falls back to per-server lookups only if the listing fails.
  Never spawn `docker compose ps` per server there: a stopped server has no cached id, so that
  meant one process per stopped server on every load. Simultaneous `getAllServersStatus` calls
  share one in-flight read.
- `src/server-management/server-status-events.service.ts` - one Docker events subscription shared
  by every `GET /servers/status-events` stream, open only while a stream is. Events map to servers
  through `findServerForContainer` (compose project `mc` service, `COMPOSE_PROJECT` prefix, or the
  legacy container name); the status is always re-read with `getServerStatus` after a 100 ms burst
  window and announced only when it changed. Every (re)connect re-reads all statuses, since events
  are lost while the stream is down. The route sends a snapshot first (changes arriving meanwhile
  are held), filters each event by the caller's visible servers, pings every 25s and closes after
  10 minutes so a revoked user stops listening; clients reconnect through `/all-status`.
- `src/common/docker/docker-api.ts` - `node:http` over `DOCKER_HOST` (unix socket or plain
  `tcp://`, e.g. a socket proxy; no TLS). Reads time out after 15s. Stats are one-shot samples:
  CPU % is measured against the previous sample this process took of the container (the first
  one costs ~1s), and samples under 2s apart share one answer. It is CPU time over the daemon's
  `read` times, never over `system_cpu_usage`: Podman's excludes idle time. `demux` handles both multiplexed
  (no TTY) and raw (TTY) streams. Logs keep the CLI's `--timestamps` line format; `since`/`until`
  accept what the logs endpoints accept and are turned into Unix timestamps.
  CPU/memory limits shown with stats come from `server.json`, not the compose file; the memory
  limit is `containerMemoryLimit(maxMemory)` (`src/common/compose/container-memory.ts`), the same
  heap-plus-headroom value the compose generator writes, never the bare `-Xmx`. A failed
  inspect on a cached id looks the container up again once before reporting a status.
- `src/database/database.module.ts` - better-sqlite3 writes `data/minepanel.db` in place, one
  transaction at a time, with the default rollback journal. Keep it off WAL: a 1.13 backend
  (sql.js) reads only the main file, so a downgrade would drop whatever sat in `-wal`. TypeORM
  turns `foreign_keys` on at connect; `onDelete: 'CASCADE'` relations depend on it. pnpm reports
  better-sqlite3's build script as ignored: that is intended, the bundled prebuilds load at runtime.
- `src/server-management/strategies/server-strategy.factory.ts` - Java/Bedrock strategy selection.
- `src/server-management/minecraft-status.util.ts` - parses the `mc-monitor` probe output (`key=value` pairs, order not guaranteed).
- `src/docker-compose/docker-compose.service.ts` - compose generation, path-to-volume mapping, server discovery.
- `src/modpacks/modpack-inspector.ts` - reads an uploaded `.zip`/`.mrpack` to tell which
  install path the itzg image needs (`curseforge-client`, `modrinth`, `server-pack`,
  `generic`) plus the loader and Minecraft version it declares. Never throws: an
  unreadable archive is reported as `generic` with `needsLoader`. Inspection runs on
  upload and on `GET /servers/:id/modpacks/:fileName/inspect`, never in `list` - reading
  an archive loads it whole.
- `src/modpacks/mod-jar-metadata.ts` - reads one mod jar's id, loader and declared side.
  Only Fabric (`fabric.mod.json` `environment`) and Quilt say which side they run on; Forge
  and NeoForge have no side field in their toml (it lives in `@Mod(dist = ...)` bytecode), so
  those jars come back `unknown` and fall through to `client-only-mods.ts`. Do not "improve"
  this by scanning class files for `Dist.CLIENT`: `@OnlyIn` marks individual members in almost
  every mod, so it would flag nearly everything.
- `src/modpacks/client-only-mods.ts` - vendored snapshot of itzg's `cf-exclude-include.json`
  globalExcludes (Apache-2.0). Only consulted where the metadata says nothing, and only ever
  as a suggestion the user confirms.
- `src/players/player-nbt.ts` - normalises `playerdata/<uuid>.dat` across formats: item
  `Count`/`tag` (before 1.20.5) vs `count`/`components`, armor/offhand inside `Inventory`
  (slots 100-103, -106) vs the 1.21.5 `equipment` compound, `Spawn*` keys vs `respawn`. Add a
  case there when Mojang changes the format; never let an unknown key throw.
- `src/players/players.service.ts` - resolves the world from `level-name` in `server.properties`
  and refuses one that escapes `mc-data`. `usercache.json` only names players; membership comes
  from world files, whitelist, ops and bans. `level.dat` (the world's game version, used for
  item textures) is read through `assertContained` like every player file.
- `src/players/item-textures.service.ts` - item/block textures are Mojang assets, so they are
  never shipped: the first authenticated profile read of a version downloads that version's
  client jar from Mojang (hosts allowlisted) and extracts `textures/item|block` into
  `data/textures/<version>/` (next to the SQLite file), staged and marked with `.done`. The
  `item-textures` route is `@Public()` so `<img>` tags work without credentials; it only serves
  that cache, never starts a download, and must not cache its 404 (the texture may still be
  downloading). Version and item names are regex-checked before they become paths.
- `src/activity/activity-tailer.service.ts` - reads `latest.log` by byte offset every 5s. A log is
  identified by the hash of its complete first line; a different hash (or a shorter file) is a
  rotation, and the lines between the last read and the rotation are drained from the newest
  `.log.gz` whose first line matches (that is where the shutdown's leave lines are). It only saves
  the cursor when it moved, so an idle log writes nothing.
- `src/activity/log-line.parser.ts` - vanilla, Paper and Forge line prefixes. Deaths are any INFO line
  starting with an online player's name that matches nothing else; add exclusions to `NOT_DEATH`.
- `src/activity/activity.service.ts` - never creates live sessions: `player-activity` owns
  `player_sessions` and calls `beginSession` (uuid, stats `baseline`, join snapshot) and
  `finalizeSession` (deltas, leave snapshot) for Java servers with the log on. The baseline is kept
  while the session is open so a panel restart can still compute deltas. History imports use their
  own state (`newImportState`) and only save sessions older than the first recorded one.
  Inventory snapshots are deduplicated by content hash and capped at 50 per player.
  Events and snapshots have a TTL (`RETENTION_DAYS`, pruned hourly) and events have a per-server
  cap (`MAX_EVENTS_PER_SERVER`) that bounds the database file. New activity data must get the
  same treatment.
- `src/files/files.service.ts` - path validation and file API boundaries.
- `src/files/files.controller.ts` - upload/download API behavior.
- `src/world-discovery/world-discovery.service.ts` - `.world` library import path and
  `listLibraryWorlds()`, which the library page reads. A world is a folder holding a
  `level.dat` or a supported archive; keep that rule in step with
  `collectWorldSources` in `server-management.service.ts` or the two world lists
  disagree about what counts.
- `src/docker-compose/docker-compose.module.ts` - provides `DockerComposeService` and
  `ServerStoreService`. Import this module; never list them as providers again, or each
  module gets its own instance and the startup migration runs once per copy.
- `src/docker-compose/server-store.service.ts` - `server.json` and the server index.
  Both are written temp-then-`rename(2)`, with the temp file fsynced before the rename
  and the directory fsynced after. Do not reach for `fs.move` here: with `overwrite` it
  unlinks the destination first, leaving a window with no file at all. That matters more
  than it looks for `server.json` — `readConfig` cannot tell an empty one from a server
  that never had one, so the caller re-imports from the generated `docker-compose.yml`
  and silently drops everything compose does not round-trip.
  `updateConfig` is the serialised read-modify-write for partial config changes.
- `src/proxy/proxy.service.ts` - proxy routes file path behavior.
- `src/proxy/proxy-router.service.ts` - generates and runs the mc-router compose project.
- `src/common/docker/host-context.service.ts` - reads the panel's own compose labels;
  used to find the panel's service name and the compose files to act on.
- `src/settings/instance-settings.service.ts` - instance-wide settings (proxy, network,
  router, Java defaults). Anything that affects every server belongs here, not in a
  user's `Settings.preferences`.
- `src/server-management/auto-scale.controller.ts` - mc-router auto-scaling webhook.
- `package.json` - backend scripts.

## Agent-Specific Instructions

General:

- Read root `AGENTS.md` before backend edits.
- Do not add dependencies/scripts unless required by the task.
- If API contract changes, update frontend usage and docs in `doc/`.
- Backend auth is private-by-default through a global JWT guard; only explicitly `@Public()` routes should bypass auth.
- Keep auth transport limited to `httpOnly` cookies and bearer headers; never add JWT support via query params.
- Refresh tokens are stored as sha256 (`auth.service.ts`, `findRefreshToken`) and looked up by hash; rows from before that switch hold a bcrypt hash and are matched by comparison until they expire. Rotation does not revoke the old token, it shortens its `expiresAt` to a 60s grace window so two concurrent refreshes (two tabs) don't log the session out. Only logout and password reset revoke immediately; `refreshSession` re-reads the old row after issuing the new pair and revokes that pair if a reset raced it. The legacy scan only covers unexpired rows and `/auth/refresh` is throttled (20/min per IP).
- `POST /servers/autoscale` (`src/server-management/auto-scale.controller.ts`) is the only `@Public()` route that controls servers. It is off unless `MC_PROXY_AUTOSCALE_TOKEN` is set, authenticates mc-router with a constant-time bearer comparison, and must keep accepting only servers present in `routes.json`.
- Optional SSO is OpenID Connect via `auth/oidc/*` (provider-agnostic; configured by `OIDC_*` env in `config.ts`). It validates the IdP `id_token` then issues the same Minepanel session cookies via `auth/utils/auth-cookies.ts`; the `client_secret` stays server-side and is never exposed. An existing account is linked by email only with `email_verified: true`, no previous `oidcSubject` and a confirmed `Users.emailVerified`; never overwrite a link. Any code that sets `Users.email` must set `emailVerified` too: true only when an `ADMIN` (never a `manageUsers` delegate) chose the address or its owner proved it with a code or the provider. A password reset proves nothing: its token is not bound to the current email. `OIDC_DISABLE_PASSWORD_LOGIN=true` blocks password login server-side (only when SSO is fully configured).

Server ID and directory safety:

- Keep server ID regex constraints (`^[a-zA-Z0-9_-]+$`) for server lifecycle endpoints.
- Do not treat `.world` as a regular server.
- Do not assume every folder in `servers/` is a server; `ServerStoreService.listServerDirs` accepts a non-reserved folder holding `server.json` or `docker-compose.yml`.

Path model and volume mapping:

- Keep this distinction explicit in code changes:
  - Container path for backend IO: `/app/servers/...`
  - Host path for compose mount lines: `<serversHostDir>/...`
- In compose generation, `./` volume entries are expanded to host absolute paths under `<serversHostDir>/<serverId>/...`.
- Java world library mounts must remain read-only (`:ro`) when mapped to `/data/.world-library/local` and `/data/.world-library/global`.

Files module behavior:

- `serverId="_root"` maps to `/app/servers` in files API.
- `serverId=".world"` maps to `/app/servers/.world/worlds` in files API.
- Other server IDs map to `/app/servers/<serverId>/mc-data`.
- `.uploads` (multipart staging) and `.upload-sessions` (chunked staging) sit inside the tree
  `_root` exposes and hold other users' half-received files. `isAdminOnlyFile` treats them as
  admin-only next to `server.json`, so non-admins get neither a listing nor a read, links included.
  A new staging folder under `servers/` must be added to `STAGING_DIRS`.
- Chunked uploads (`upload-sessions.service.ts`): creates are queued, capped per user
  (`MAX_SESSIONS_PER_USER`; a session idle for at least 15 minutes is replaced, and only when no
  chunk is in flight) and checked against the free space minus what
  the other sessions still have to write (idle sessions excluded). `complete` and a chunk share
  one `busy` lock, and `abort` is refused while a `complete` runs: with overwrite the move removes
  the target first. Modpacks reuse the sessions through `createFor`/`completeFor` with
  `kind: 'modpack'`; a session completes only for the kind it was opened with.
- Preserve traversal protection (`normalize` + `startsWith(basePath + path.sep)`, or equal to it).
  A bare `startsWith(basePath)` lets `_root` reach siblings such as `/app/servers-old`.
- `serverId` is a percent-decoded route param (`..%2F` arrives as `../`), so any other id must
  match `^[a-zA-Z0-9_-]+$` before it is joined into a path. Checking containment against a base
  built from it proves nothing.

Data migration and compatibility:

- Keep misplaced data migration logic (`server root -> mc-data`) intact when touching server creation.
- Preserve Java/Bedrock compatibility in lifecycle and command execution paths.

Runtime stats (`/servers/:id/runtime-stats`, `/servers/all-runtime-stats`):

- Player totals and version come from `mc-monitor status|status-bedrock` run with `docker.exec`,
  the binary the itzg images already ship for their healthcheck. No RCON password, no npm dependency,
  works on both editions.
- **A failed probe must never render as `0` players.** `playersOnline`/`version` stay `null` and
  `gameReachable` is `false`; `playersMax` falls back to `maxPlayers` from `server.json`.
- Edition and `maxPlayers` are read through `ServerStoreService.readConfig`, never from the
  generated compose file.
- Probes are cached per server (`STATUS_PROBE_TTL_MS`) with in-flight dedupe, and container start
  times come from the same container inspect. The home page and the server page both poll: do not
  add a docker spawn per server per request.
- Bedrock permission fix depends on host path mount and UID/GID from compose; do not break this flow.
- Bedrock runs NetherNet (26.60+ clients cannot use RakNet): the game port is published as
  `<port>:19132/udp` and `<port>:19132/tcp`, and `SERVER_UDP_PORTS` advertises
  `<public-ip>:<port>:19132` (network settings IP literal, else itzg's `<public_ipv4>` lookup).
  Keep the UDP mapping first: `getServerPort` reads `ports[0]`.

Monitoring (`src/metrics/`):

- `monitoring.service.ts` shares a 10s cache and in-flight requests between live views and
  the sampler. Native `neoforge tps` is tried first for NeoForge/CurseForge; spark is
  used where it returns usable RCON output (its async commands can return empty).
- Native TPS is estimated from tick duration. Persist `tickSource` and keep native
  `msptMean` separate from spark `msptMedian`/`msptP95`; never silently mix statistics.
- Read only the overall NeoForge row, not a dimension. Fixed commands execute via
  container-local `rcon-cli` with a timeout; credentials never reach the browser.
- A per-server `tickCommand` (+ optional `tickTpsPattern`/`tickMsptPattern`) in `server.json`
  replaces the built-in probes when set. It is admin-only, saved through
  `PUT /servers/:id/tick-command` (stripped from the whole-form `PUT :id`, dropped for non-admins
  on create and clone since the sampler runs it as RCON, audited with the command text, no compose regen)
  and run over `readTickCommand` (always after a `--`, so a command can never be read as an rcon-cli flag); `POST /metrics/:id/tick-test` runs a candidate once.
  Parsing lives in `tick-stats.ts` (`parseTickOutput`): patterns need a capture group, input is
  capped at 4 KB, and unreadable output is null, never a guess or a fallback probe.
  Patterns are operator-written and run on the shared event loop, so every match goes through
  `matchWithTimeout` (a `node:vm` context, 50 ms): never call `regex.exec` on one directly, and do
  not swap this for a shape heuristic like safe-regex. Save/test also reject a slow pattern
  (`isTickPatternSlow`). `MonitoringService` pauses a custom command for 15 minutes after 5
  consecutive unusable replies (empty, unrecognised, pattern timeout; RCON connection failures do
  not count) and retries once; the breaker is keyed by command+patterns, so editing resets it. TabTPS
  `/tickinfo` (1m TPS, 60s average MSPT) is auto-detected. Spark replies do not come back over
  RCON (lucko/spark#119), so do not build features that depend on them.
- Failed, stopped, unsupported and RCON-disabled probes have null tick values.
  Bedrock keeps CPU/RAM/player monitoring. Historical columns are nullable for old rows.

## Required AGENTS.md Content

Every backend AGENTS update must include:

- Project purpose
- Architecture
- Key commands
- Code patterns
- Critical files
- Specific agent instructions
- Context Maintenance Rule

## Writing Tips (Mandatory)

- Be specific: prefer file paths and concrete rules over generic advice.
- Reference key files directly for high-risk areas (paths, compose, files API).
- Keep only high-signal context; remove noise.
- Add or tighten rules when recurring mistakes appear.

## Context Maintenance (Golden Rule)

The agent must keep `backend/AGENTS.md` and `backend/README.md` updated whenever backend workflow, architecture, commands, or conventions change.

`src/files/files.service.ts` copies an existing `server.properties` to a timestamped `.bak` sibling before every text write. If backup creation fails, the write must fail; retain this behavior for both guided and raw file editing.

Player activity (`src/player-activity/`): commit session changes and the log cursor in one
transaction. Bound Docker log windows to 10,001 lines; overflow is an unknown interval.
Boot changes and gaps over two minutes interrupt open sessions at the last observation.
Do not parse chat as join/leave events. Java identity is name-based; Bedrock uses XUID.
`player-stats.service.ts` must keep realpath containment, file-size limits, and UUID validation;
never expose raw player/world files through the activity API.

Notification delivery: `src/notifications/notifications.service.ts` consumes the instance
SMTP and channel settings, with independent provider calls and timeouts. Telegram tokens
are encrypted in `InstanceSettings.telegramTokenEnc`, never inside the preferences JSON
or API responses. Test delivery is admin-only and uses saved destinations. Channel flags
and lifecycle/alert switches do not affect auth emails. Do not log provider errors that
may contain credentials. The legacy first configured user Discord webhook remains supported.

`notifications/notification-monitor.service.ts` owns the independent one-minute disk/backup loop. Use `statfs(serversDir)` for the actual data filesystem, bounded `execFile` Docker calls and `ServerStoreService.readConfig` for backup settings. Unknown probes never establish recovery. Backup failure markers are explicit, logs are capped and never included in delivery. State is bounded to current servers and resets on restart. Account mail and notifications share the AuthMailService instance exported by SettingsModule.

Notification backups resolve Compose service IDs with the same project prefix and working directory as server management; never assume a Minecraft container name. Missing containers are stopped, not probe failures. Empty resource samples must preserve incidents and cooldowns. Unreadable Telegram credentials disable only Telegram. Test failures log only allowlisted reason codes/statuses, never raw provider errors.

Notifications use bounded, single explicit-429 retries and `wait=true` for Discord. Never retry an ambiguous timeout. Per-channel outcomes are transient and fenced on configuration changes. Task failures omit command output and intentional skips; game failure stays distinct from unknown probes; backup freshness is filtered Java/restic metadata, not an integrity check.

ntfy and Slack use the shared notification fan-out and admin-only integration settings.
Keep ntfy tokens and Slack webhook URLs encrypted and write-only; preserve omitted secrets.
For ntfy, an origin change (scheme, host or port) clears an omitted token; an explicitly supplied replacement is accepted.
An unreadable ntfy token must fail the channel rather than publish anonymously. Both channels
start disabled, reject HTTP redirects and reuse bounded explicit-429 retry and delivery outcomes.


Lifecycle operations dispatch notifications in the background; delivery failures must not delay
stop, force-stop, delete or start-error responses. Backup freshness uses the backup sidecar
StartedAt, since restarting only Minecraft does not reset the backup schedule.

Backup schedule: `backupCron` (empty = interval mode) becomes `CRON_SCHEDULE` plus `TZ` in the sidecar. It lands in a BusyBox crontab, so `common/compose/backup-cron.ts` accepts only what BusyBox parses (numeric fields, Sunday `0`, never `7`). That file is duplicated in `frontend/src/lib/server-config/`; edit both, the spec fails on drift.

On-demand backups (`startBackup` in `server-management.service.ts`) run `backup now` in the running `backup` sidecar, found by Compose service ID, and track one run per server in memory. mc-backup exits 0 when the backup method fails, so the output is checked too; never forward it to notifications.

Restic snapshot restore uses a temporary Compose backup service, filters full /data snapshots by server hostname, verifies the staged data, and preserves the previous directory. Keep start, restart, deletion and data reset fenced during restore. Drain admitted file mutations before replacing game data and cover file-browser writes through both server IDs and the admin root. Serialize recovery per server and verify the published directory before rotating the rollback copy.
