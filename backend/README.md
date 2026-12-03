# Minepanel Backend

NestJS API used by Minepanel to manage Minecraft servers through Docker.

## Stack

- NestJS 12
- TypeORM + sql.js (SQLite)
- JWT auth

## Run

```bash
pnpm install          # at the repo root (pnpm workspace)
pnpm dev:backend      # or: cd backend && pnpm start:dev
```

API default port: `8091`.

## Useful Commands

```bash
# from backend/ (or prefix with `pnpm --filter ./backend` at the root)
pnpm build
pnpm lint
pnpm test
pnpm test:e2e
```

## Base Path

- `BASE_PATH` adds a global API prefix such as `/api`.
- When it is set, the health endpoint becomes `<BASE_PATH>/health`.
- `FRONTEND_URL` and `NEXT_PUBLIC_BACKEND_URL` should match the final browser and API URLs.

## Main Modules

- `src/server-management/` - server lifecycle and runtime actions
- `src/docker-compose/` - compose generation
- `src/files/` - file operations
- `src/notifications/` - independent Discord, SMTP email, Telegram, ntfy and Slack delivery for lifecycle events and alerts; admin-managed instance settings and masked Telegram credentials
- `src/auth/` - authentication
- `src/system-monitoring/` - host metrics
- `src/metrics/` - live resources and tick performance, plus 7-day history. Native
  NeoForge/CurseForge TPS is an estimate from mean tick time; compatible spark
  responses provide 1-minute TPS and 10-second median/P95 MSPT. RCON stays inside
  the container. Missing measurements remain null.

Every text save of an existing `server.properties` creates a timestamped `.bak` copy beside the file before writing. A failed backup stops the save.

## References

- Backend agent rules: `backend/AGENTS.md`
- Root project guide: `Readme.md`

Player activity is collected in `src/player-activity/` every 30 seconds from bounded Docker
logs, with sessions and cursors persisted atomically in SQLite. Server-authorized list/detail
endpoints live at `/servers/:id/player-activity`. Saved Java counters are read on demand with
file-size and realpath boundaries. No game files or RCON settings are changed.

Availability samples exclude planned stops and clean auto-stops. Metric and availability
retention pruning runs hourly; log presets require the same view-logs permission as logs.

Deletion coordinates with metrics and log presets through registered deletion guards.
Pending samples are invalidated and started writes finish before database cleanup. Other
servers remain eligible for sampling; preset writes for the target resume afterwards.
If cleanup fails, the server files and ID remain
in place for a retry; preset writes to missing servers are rejected.

Bedrock world snapshots use `GET` and `POST /servers/:id/backups/bedrock` to list and create
local backups. The game must be running to create one. `POST /servers/:id/backups/bedrock/:snapshotId/restore`
restores the snapshot’s named world while the game is stopped. The backend retains snapshots under
the server’s `backups/bedrock/` directory and interrupted-operation journals beside SQLite.
Both operations require the managed `mc-data:/data` mount. A restore verifies SHA-256 file checksums before replacing the world. The restore response includes `cleanupPending`. When true, the replacement is installed and the panel retries cleanup before allowing the server to start.

`POST /servers/:id/command` uses Java RCON or the Bedrock image’s `send-command` helper. Successful Bedrock dispatch returns `delivery: "sent"`. Read the shared server log with log permission for game output.

Opt-in disk and backup probes run independently every minute, with bounded Docker commands and no raw log forwarding. Recovery notifications require an observed incident followed by valid healthy state. Disk/backup repeats are configurable independently of per-server CPU/RAM rules.

`SettingsModule` exports the single shared `AuthMailService` transporter used by account emails and notification delivery. Telegram decryption failures are isolated from other channels. Backup probes use Compose service IDs; empty samples preserve active alert state. Crash log tails are included only in Discord embeds.

Lifecycle controls return after the server operation completes; notification delivery continues
in the background. Backup freshness follows the backup sidecar startup time.
