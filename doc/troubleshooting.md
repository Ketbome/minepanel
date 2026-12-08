---
title: Troubleshooting Guide - Minepanel
description: Comprehensive troubleshooting guide for Minepanel - Fix Docker errors, CORS issues, connection problems, server startup failures, authentication errors, and performance optimization. Step-by-step solutions.
head:
  - - meta
    - name: keywords
      content: minepanel troubleshooting, docker errors, cors errors, connection issues, server not starting, authentication problems, debug guide, error solutions
  - - meta
    - property: og:title
      content: Minepanel Troubleshooting Guide
  - - meta
    - property: og:description
      content: Solutions for common Minepanel problems. CORS errors, Docker issues, authentication, and server startup failures.
---

# Troubleshooting

Common issues and how to solve them. Start from what fails:

```mermaid
flowchart TD
    Q{"What fails?"}
    Q -->|"page won't load"| C["Connection Issues"]
    Q -->|"can't sign in"| A["Authentication"]
    Q -->|"server down"| S["Server Management"]
    Q -->|"mods missing"| M["Mod/Plugin Issues"]
    Q -->|"can't join"| N["Networking guide"]
```

[Connection](#connection-issues) · [Authentication](#authentication-issues) ·
[Server management](#server-management-issues) · [Mods and plugins](#mod-plugin-issues) ·
[Bedrock](#bedrock-specific-issues) · [Networking](/networking#troubleshooting)

## Quick Checks

Before diving into specific problems, try these:

<TerminalCommand
  title="quick-checks"
  command="docker compose ps"
  :outputs="[
    'NAME                  STATUS      PORTS',
    'minepanel-frontend    Up          0.0.0.0:3000->3000/tcp',
    'minepanel-backend     Up          0.0.0.0:8091->8091/tcp',
    'Tip: run docker compose logs --tail 100 if any service is down'
  ]"
/>

```bash
# Check if containers are running
docker compose ps

# View logs
docker compose logs backend
docker compose logs --tail 100

# Check Docker daemon
docker ps

# Restart everything
docker compose restart
```

## Installation Issues

### Worlds tab does not show my world

**Symptoms:** Worlds list is empty or missing entries.

**Checklist:**

1. Upload world sources to either:
   - `servers/<server-id>/worlds/` (local)
   - `servers/.world/worlds/` (World Library, global)
2. Supported formats:
   - Folder containing `level.dat`
   - `.zip`, `.tar`, `.tar.gz`, `.tgz`
3. If the world is inside nested folders, ensure one of them contains `level.dat`
4. For Discover Worlds imports, only archive files are accepted (`.zip`, `.tar`, `.tar.gz`, `.tgz`)
5. CurseForge search/import requires a configured API key in Settings

### World switch applied but server starts old world

**Symptoms:** You select a world, restart, but old level remains.

**Cause:** By default, `WORLD` only copies if target level doesn't exist.

**Solution:**

- Enable **Force world copy** in the Worlds tab (`FORCE_WORLD_COPY=TRUE`)
- Or choose a different `LEVEL` name so a new target folder is created

### Docker Not Found

**Error:** `docker: command not found` or `docker compose: command not found`

**Solution:**

```bash
# Install Docker
curl -fsSL https://get.docker.com | sh

# Add your user to docker group
sudo usermod -aG docker $USER

# Log out and back in, then test
docker --version
docker compose version
```

### Permission Denied

**Error:** `permission denied while trying to connect to the Docker daemon socket`

**Solution:**

```bash
# Add user to docker group
sudo usermod -aG docker $USER

# Log out and back in, or:
newgrp docker

# Verify
docker ps
```

### Port Already in Use

**Error:** `port is already allocated` or `address already in use`

**Solution:**

```bash
# Find what's using the port
sudo lsof -i :3000
sudo lsof -i :8091

# Option 1: Stop the conflicting service
sudo systemctl stop <service-name>

# Option 2: Change Minepanel ports in .env
FRONTEND_PORT=3001
BACKEND_PORT=8092
# ...and the URLs that contain them
FRONTEND_URL=http://localhost:3001
NEXT_PUBLIC_BACKEND_URL=http://localhost:8092

docker compose down
docker compose up -d
```

## Connection Issues

### Can't Access Frontend

**Symptoms:** Browser shows "Can't connect" or "Connection refused"

| Check | Command | Expected |
| --- | --- | --- |
| Containers up | `docker compose ps` | `backend` and `frontend` are `Up` |
| Backend errors | `docker compose logs backend` | No startup error |
| Port answers | `curl http://localhost:3000` | HTML |
| Firewall | `sudo ufw allow 3000/tcp` | Port reachable |

### Blank page or "Application error" while navigating

**Symptoms:** A page fails to render (blank screen or a client-side exception) and DevTools shows a React hydration error (`#418`) followed by `NotFoundError: Failed to execute 'insertBefore' on 'Node'`. Usually only in one browser.

**Cause:** Something rewrote the page HTML before React took over. The two known sources are the browser's automatic page translation and extensions that inject content into the page.

**Solutions:**

1. Update to the latest Minepanel version. The panel now declares itself as non-translatable and its first render no longer depends on runtime settings.
2. Disable automatic translation for the panel (Chrome: right-click → **Translate to...** → **Never translate this site**).
3. Retry in a private window with extensions disabled to confirm the cause.
4. Hard refresh with `Ctrl+Shift+R` after updating.

### Can't Access from Remote

**Symptoms:** Works on `localhost` but not from other devices

**Solutions:**

1. **Use the address you browse to**, not `localhost`, in `.env`:

```bash
FRONTEND_URL=http://YOUR_IP:3000
NEXT_PUBLIC_BACKEND_URL=http://YOUR_IP:8091
```

2. **Firewall configuration:**

```bash
# Ubuntu/Debian
sudo ufw allow 3000/tcp
sudo ufw allow 8091/tcp

# CentOS/RHEL
sudo firewall-cmd --permanent --add-port=3000/tcp
sudo firewall-cmd --permanent --add-port=8091/tcp
sudo firewall-cmd --reload
```

3. **Check router port forwarding** (if accessing from internet)

4. **Apply the change** (`.env` is only read when the container is created):

```bash
docker compose up -d
```

### Panel does not load inside an iframe

The panel only allows being framed by its own origin (`X-Frame-Options: SAMEORIGIN` and
`frame-ancestors 'self'`), so another site cannot overlay it to trick an admin into clicking
actions. Dashboards that embed pages in an iframe (Home Assistant, Organizr, Homarr) show a
blank frame; open the panel in its own tab or link to it instead.

### CORS Errors

**Symptoms:** Console shows CORS policy errors, API calls fail

**Solution:**

`FRONTEND_URL` must match EXACTLY the address in the browser bar:

| You open the panel at | `FRONTEND_URL` | `NEXT_PUBLIC_BACKEND_URL` |
| --- | --- | --- |
| `http://localhost:3000` | `http://localhost:3000` | `http://localhost:8091` |
| `http://192.168.1.100:3000` | `http://192.168.1.100:3000` | `http://192.168.1.100:8091` |
| `https://minepanel.yourdomain.com` | `https://minepanel.yourdomain.com` | `https://api.yourdomain.com` |

Apply with `docker compose up -d` (`restart` keeps the old values).

## Authentication Issues

### Can't Login

**Error:** "Invalid credentials" with correct password

| Situation | What to do |
| --- | --- |
| No user exists yet | The panel shows the admin registration form instead of the login form |
| Forgotten password | [Forgot your password?](/administration#forgot-your-password) |
| Database missing | `ls -l data/minepanel.db`; if it is gone, `docker compose down && docker compose up -d` creates an empty one |
| Password login disabled | Only SSO works: [Locked out with SSO only](/administration#locked-out-with-sso-only) |
| Anything else | [Password Management](/administration#password-management) |

### Stuck on "Verifying authentication..."

**Symptoms:** Login appears successful, but dashboard keeps loading on "Verifying authentication...".

**Cause:** Browser is rejecting auth cookies because they are marked `Secure` while the panel is being accessed over plain HTTP.

**Quick checks:**

1. Open browser DevTools → **Network** and inspect `/auth/me` response (usually `401` in this case).
2. Open DevTools → **Application/Storage → Cookies** and verify whether `access_token`/`refresh_token` are being stored.

**Solutions:**

1. **Recommended:** Use HTTPS and set `FRONTEND_URL` / `NEXT_PUBLIC_BACKEND_URL` to `https://...`.
2. **HTTP fallback (LAN/dev only):** Enable insecure auth cookies explicitly:

```yaml
environment:
  - ALLOW_INSECURE_AUTH_COOKIES=true
```

Then recreate the containers so the variable is read:

```bash
docker compose up -d
```

### JWT Token Errors

**Error:** "Invalid token" or "Token expired"

**Solutions:**

1. **Clear browser cache and cookies**
2. **Log out and log back in**
3. **Check JWT_SECRET** hasn't changed:

```yaml
environment:
  - JWT_SECRET=same_secret_as_before
```

### Backend won't start: "JWT_SECRET holds an inline .env comment"

A `.env` copied from an older `.env.example` has `JWT_SECRET=   # Generate with: ...`. Docker Compose reads the comment as the value, so the panel was signing sessions with a publicly known secret. Put the comment on its own line and set a real value:

```bash
openssl rand -base64 32
```

Everyone has to sign in again, and secrets stored in the panel (SMTP password, OIDC client secret, CurseForge API key) must be re-entered because they are encrypted with a key derived from `JWT_SECRET`.

## Server Management Issues

### Can't Create Server

**Error:** Server creation fails

**Solutions:**

1. **Check Docker socket access:**

```bash
ls -l /var/run/docker.sock
# Should be readable by Docker group
```

2. **Check BASE_DIR:**

```yaml
environment:
  - BASE_DIR=/absolute/path # Must be absolute!
```

3. **Check disk space:**

```bash
df -h
```

4. **View detailed error:**

```bash
docker compose logs backend | grep -i error
```

### Server won't start: "invalid project name"

A `.env` copied from an older `.env.example` has `COMPOSE_PROJECT=   # comment`. Docker Compose reads the comment as the value. Minepanel now ignores an invalid `COMPOSE_PROJECT` and logs a warning, but fix the file: leave the value empty (or a prefix such as `panel`) and put comments on their own line. Check `JWT_SECRET`, `BACKUP_BASE_DIR`, `BASE_PATH` and the `OIDC_*` lines for the same trailing comment.

### Server Data Goes to the Wrong Host Folder

**Symptoms:** A created server runs, but its files land somewhere other than where you mounted
the data, or the generated `docker-compose.yml` points at a path that doesn't exist on the host.

**Cause:** `BASE_DIR` (the host path that maps to `/app`) didn't match where you actually
mounted the data. Generated server compose files use host paths derived from it.

**Solution:** This is now auto-detected — Minepanel reads the real host source of its own
`/app/servers` and `/app/data` mounts at startup, so you can leave `BASE_DIR` unset and it will
match your mounts. If you previously hardcoded it to a wrong value, remove it (or fix it) and
**restart each affected server** — the compose file is regenerated from `server.json` on every
start, so there is nothing to recreate and no data to move. If you set `BASE_DIR` and it differs
from the detected path, the startup logs warn you and the detected path wins.
See [Configuration → Base Directory](/configuration#base-directory-host-path).

::: tip Named volumes
Mounting `minepanel_data:/app/servers` instead of a host directory works: the panel resolves
the volume to its real location (`/var/lib/docker/volumes/<name>/_data`) and mounts from there.

Before 1.12.1 it derived the parent of that path instead, dropping `_data`, so every generated
mount pointed at an empty directory Docker then created — servers came up blank and mc-router
could not read `routes.json`. If you ran a named-volume install on 1.12.0, check that your
servers are reading the data you expect before starting them again.

Mounting a **subpath** of a volume (`volume: subpath: data` in the long syntax) works from
1.12.4. `docker inspect` reports the volume root as the mount source even then, so before that
the panel wrote its files to `_data/<subpath>/...` while the generated mounts pointed at
`_data/...` — mc-router found an empty `proxy/` folder next to the real one and crash-looped.

Volumes on a non-local driver (NFS, CIFS) cannot be resolved this way. The panel says so at
startup and falls back to `BASE_DIR`; use a bind mount for those.
:::

### Servers or mc-router mount `/app/servers/...` or `/app/data/...` after an auto-update

**Symptoms:** The panel worked until Watchtower (or a script that recreates the container)
updated it. Afterwards the generated mc-router compose file mounts `/app/data/proxy:/data`, or a
server's compose file mounts `/app/servers/<id>/mc-data`, and the container finds an empty
directory: mc-router crash-loops on a missing `routes.json`, a server generates a fresh world.

**Cause:** The panel asks Docker about its own mounts with `docker inspect $HOSTNAME`. Docker
sets `HOSTNAME` to the container id at creation, but Watchtower recreates the container by
copying its old configuration, hostname included, so the recreated panel carries the *previous*
container's id and the inspect fails. Before 1.12.11 that failure looked the same as running
outside Docker, so the panel fell back to its own container paths and wrote them into the
compose files as if they were host paths.

**Solution:** From 1.12.11 the panel also reads its id from `/proc/self/mountinfo`, which
survives recreation, and when it cannot inspect itself at all it refuses to start servers or
mc-router instead of guessing. The startup log says which id it tried and why it failed.

On an older version, or to recover: recreate the panel with Compose so it gets a fresh id and
start the affected servers again (their compose files are regenerated on every start):

```bash
docker compose up -d --force-recreate backend
```

`docker restart` is not enough: it keeps the stale hostname. If a server was started against
the empty directory, its real data is still in whatever backs `/app/servers`: `servers/<id>/mc-data`
for a bind mount, `<volume>/_data/<id>/mc-data` for a named volume. The empty copy is at the
literal `/app/servers/<id>` path on the host and can be deleted.

### A server is missing from the dashboard

The list is built from `servers/servers.json`, an index the panel rebuilds from the folders.
Deleting it is safe and forces a rebuild:

```bash
rm servers/servers.json
docker compose restart backend
```

If the server is still missing, check the backend log for `Could not migrate`: a server whose
`docker-compose.yml` cannot be parsed is skipped on purpose and left untouched, rather than
imported as a blank configuration. Fix the file and restart.

A server's own configuration lives in `servers/<id>/server.json`. That one is **not**
disposable — it is the source of truth, and the generated `docker-compose.yml` is rebuilt from
it every time the server starts.

### Server Won't Start

**Symptoms:** Server status shows "error" or "exited"

Read the reason first: the server's **Logs** tab (it flags errors in the log), or
`docker logs <server-container-name>`. When the panel cannot even start the container, the
reason is in `docker compose logs backend`.

![Logs tab with live logs and error detection](/img/troubleshooting.webp)

| Message or symptom | Cause | Fix |
| --- | --- | --- |
| `port is already allocated` | Another server or program uses the port | `sudo lsof -i :25565`, then change **Server Port** in the **Network** tab |
| `Minimum memory limit can not be less than memory reservation limit` | The container limit (**Maximum Memory (JVM)** plus headroom) is below **Memory Reservation (Docker)** | In **Resources**, lower the reservation or raise the maximum |
| `OutOfMemoryError`, container killed | Not enough memory for the world or modpack | Raise **Initial/Maximum Memory (JVM)** in **Resources** |
| EULA error | `EULA=TRUE` missing | Minepanel always writes it; start the server again so its compose file is regenerated |

If it still fails:

1. **Restart Docker:**

```bash
sudo systemctl restart docker
docker compose restart
```

### Server Stuck in "Starting"

**Solutions:**

1. **Give it more time** - First start can take 5-10 minutes
2. **Check logs** for actual progress
3. **Check resources:**

```bash
docker stats
# Ensure enough CPU/RAM available
```

4. **Force restart:**

```bash
docker restart <server-container-name>
```

## Proxy Issues

### Proxy goes back to "stopped" right after Start proxy

The panel could not start the `mc-router` or `mc-velocity` container. The error toast says
why; versions up to 1.13.24 only wrote the reason to the backend log.

![Start proxy failing because port 25565 is taken](/img/proxy-start-error.webp)

```mermaid
flowchart TD
    A["Start proxy fails"] --> B{"Message"}
    B -->|"port allocated"| C["Change the port"]
    B -->|"/app/data"| D["Mount ./data"]
    B -->|"stops later"| E["Read its log"]
```

| Message | Cause | Fix |
| --- | --- | --- |
| `Bind for 0.0.0.0:25565 failed: port is already allocated` | A server, an old `mc-router` from the 1.x `proxy` profile, or another program uses the port | `docker ps --filter publish=25565`, stop it, or change **Router port** and **Save** before **Start proxy** |
| `Nothing is mounted at /app/data` | The backend has no `/app/data` volume | Use the volumes from the current [`docker-compose.yml`](/installation) |

Where to look:

```bash
# Why the panel could not start it
docker compose logs backend | grep -iE "velocity|mc-router"

# The proxy's own log, once its container exists
docker logs mc-velocity    # Velocity
docker logs mc-router      # mc-router
```

::: tip Router port
**Start proxy** uses the saved **Router port**. Change the field, press **Save**, then start it.
:::

## Mod/Plugin Issues

### Mods Not Downloading

**Symptoms:** Modrinth or CurseForge mods don't appear

**Solutions:**

1. **Check API key** (for CurseForge):

```yaml
environment:
  CF_API_KEY: your_actual_key
```

2. **Check server logs:**

```bash
docker logs <server-name> | grep -i "modrinth\|curseforge"
```

3. **Verify project names:**

- Test on Modrinth website first
- Check spelling of project slugs
- Ensure compatibility with Minecraft version

4. **Network issues:**

```bash
# Test connectivity from container
docker exec <server-name> ping modrinth.com
docker exec <server-name> ping api.curseforge.com
```

### Version Conflicts

**Symptoms:** Server crashes, "incompatible" errors

**Solutions:**

1. **Check Minecraft version matches mods**
2. **Verify loader version** (Fabric/Forge/Neoforge)
3. **Check mod dependencies**
4. **Remove conflicting mods** one by one

## File Browser Issues

### Can't Upload Files

**Solutions:**

1. **Check permissions:**

```bash
ls -ld servers/your-server/mc-data
# Should be writable
```

2. **Check disk space:**

```bash
df -h
```

### Can't Edit Files

**Symptoms:** Changes don't save

**Solutions:**

1. **Stop server first** before editing critical files
2. **Check file permissions**
3. **Use correct file encoding** (UTF-8)

## Performance Issues

### High CPU Usage

**Solutions:**

| Fix | Where | Sets |
| --- | --- | --- |
| Limit CPU and memory | **Resources**: CPU Limit, Maximum Memory | `deploy.resources.limits` |
| Aikar's flags | **Resources**: Use Aikar's Flags | `USE_AIKAR_FLAGS=true` |
| Lower view distance | **Game** tab | `VIEW_DISTANCE`, `SIMULATION_DISTANCE` (e.g. 6 and 4) |

The **Metrics** tab shows which servers use the CPU.

### High Memory Usage

**Solutions:**

1. **Increase swap:**

```bash
# Check current swap
free -h

# Add swap
sudo fallocate -l 4G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
```

2. **Lower server memory allocation**
3. **Use Paper/Purpur** instead of Vanilla

### Slow Response Times

**Solutions:**

1. **Use SSD** instead of HDD
2. **Increase server resources**
3. **Enable Auto-Pause** for idle servers in the **Lifecycle** tab (`ENABLE_AUTOPAUSE`,
   `AUTOPAUSE_TIMEOUT_EST`)

## Database Issues

### Database Locked

**Error:** "database is locked"

**Solution:**

```bash
# Stop all containers
docker compose down

# Wait a few seconds
sleep 5

# Start again
docker compose up -d
```

### Corrupted Database

**Symptoms:** Errors loading servers, UI broken, `database disk image is malformed`

Saves are atomic (written to `minepanel.db.tmp`, then renamed over the database), so a host
crash leaves the previous or the new file, never a partial one. A leftover `minepanel.db.tmp`
is harmless. Versions before this change rewrote the file in place and could truncate it if
the host died mid-save; [issue #381](https://github.com/Ketbome/minepanel/issues/381)
describes how to recover the rows that survived.

**Solutions:**

1. **Restore from backup:**

```bash
docker compose down
cp data/minepanel.db.backup data/minepanel.db
docker compose up -d
```

2. **If no backup, reset:** (loses all data)

```bash
docker compose down
rm data/minepanel.db
docker compose up -d
```

## Docker Issues

### Container Keeps Restarting

**Solutions:**

1. **Check logs:**

```bash
docker compose logs --tail 100
```

2. **Check for crashes:**

```bash
docker inspect $(docker compose ps -aq backend) | grep -A 10 '"State"'
```

3. **Verify environment variables:**

```bash
docker compose config
```

### Can't Pull Image

**Error:** "error pulling image configuration"

**Solutions:**

1. **Check internet connection**
2. **Check Docker Hub status**
3. **Clear Docker cache:**

```bash
docker system prune -a
```

4. **Manual pull:**

```bash
docker pull ketbom/minepanel-backend:latest
docker pull ketbom/minepanel-frontend:latest
```

## Bedrock-Specific Issues

### Can't Connect to Bedrock Server

**Symptoms:** Minecraft client shows "Unable to connect to world"

**Solutions:**

1. **Check the port is open over TCP and UDP:**

```bash
# NetherNet: TCP signaling and UDP gameplay on the same port
sudo ufw allow 19132/tcp
sudo ufw allow 19132/udp

# Check firewall
sudo ufw status
```

2. **Port forwarding:**

If accessing from internet, ensure the router forwards the port over both TCP and UDP.

3. **LAN visibility:** add `ENABLE_LAN_VISIBILITY=true` under **Advanced → Environment
   Variables** (admin only).

4. **Online mode:**

If using Xbox Live accounts, ensure `ONLINE_MODE=true`.

5. **NetherNet (Bedrock 26.60+):**

Bedrock 26.60 clients no longer join over RakNet, and the server log prints a "TRANSPORT TYPE
ERROR" banner when `transport=raknet`. Minepanel runs Bedrock servers with `TRANSPORT=nethernet`,
publishes the game port over TCP and UDP, and sets `SERVER_UDP_PORTS` to
`<public-ip>:<port>:19132`. Restart servers created before this change so their compose file
picks it up. If players still cannot join:

- The address in `SERVER_UDP_PORTS` must be reachable by the client. Set an IP address (not a
  hostname) in **Settings → Network**, or leave it empty so the container looks it up at startup.
  The lookup needs outbound internet; if it fails, the container exits with "Unable to resolve
  public IP".
- LAN players need NAT loopback on the router, because UDP goes to the advertised public IP even
  when they add the server by its LAN IP. For a LAN-only server, set
  `SERVER_UDP_PORTS=<lan-ip>:<port>:19132` in the environment variables and have players add the
  server with the LAN IP.
- A custom `TRANSPORT=raknet` environment variable overrides the default; remove it.

This needs `itzg/minecraft-bedrock-server` 2026.11.1 or newer (the default `latest` tag is).

### Bedrock Commands Not Working

**Symptoms:** Commands sent but nothing happens

**Solutions:**

1. **Check delivery and output.** Open **Commands** on the running server and send `list`. A delivery acknowledgement means the helper sent the line. With **View logs**, read recent server output in the same tab. From the Docker host:

```bash
docker logs <bedrock-server-name> --tail 50
```

2. **Verify command syntax:**

```bash
# Correct
docker exec CONTAINER entrypoint-demoter --match /data send-command "say Hello"

# Not RCON - Bedrock doesn't support RCON
```

### Bedrock Server Stuck Starting

**Solutions:**

1. **EULA acceptance:**

```yaml
environment:
  EULA: 'TRUE'
```

2. **Version issues:**

```yaml
environment:
  VERSION: LATEST # or specific like "1.21.0.03"
```

3. **Check logs for specific error:**

```bash
docker logs <bedrock-server-name>
```

## Command & Auto-Stop Issues

### Server Restarts After Auto-Stop

**Symptoms:** Server stops due to Auto-Stop, then container starts again immediately.

**Cause:** Restart policy is incompatible with Auto-Stop.

**Solution:** In the **Lifecycle** tab, with Auto-Stop on, the restart policy must be **No
restart**. Minepanel enforces this on save (`enableAutoStop=true` ⇒ `restartPolicy=no`), so
saving the server once fixes an older configuration.

### Command Fails with Strange Characters / Malformed Input

**Symptoms:** Commands fail unexpectedly, especially after paste from terminal/chat tools.

**Cause:** Hidden control or ANSI characters in command input.

**Solution:**

- Re-type or paste plain text command.
- Minepanel now normalizes command input (trim + control-char removal).
- Empty commands after normalization are rejected as invalid payload.

### Console Response Shows Color Codes

**Symptoms:** Response includes raw ANSI sequences like `\x1b[32m`.

**Solution:**

Minepanel now strips ANSI escape sequences from command responses before returning them to the frontend.

---

## Still Having Issues?

### Collect Debug Information

```bash
# System info
uname -a
docker --version
docker compose version

# Container status
docker compose ps

# Recent logs
docker compose logs --tail 200 > minepanel-logs.txt

# System resources
docker stats --no-stream

# Disk space
df -h
```

### Get Help

1. **Check the [FAQ](/faq)** for common questions
2. **Search [GitHub Issues](https://github.com/Ketbome/minepanel/issues)**
3. **Create a new issue** with:
   - Your debug information
   - Steps to reproduce
   - Expected vs actual behavior
   - Screenshots if applicable

### Emergency Reset

If nothing works and you need to start fresh:

::: danger
This removes EVERYTHING!
:::

```bash
# Stop everything
docker compose down -v

# Remove all data
rm -rf data/ servers/

# Remove images
docker rmi ketbom/minepanel-backend ketbom/minepanel-frontend

# Start fresh
docker compose up -d
```

## Next Steps

- Review [Administration Guide](/administration)
- Check [Configuration Reference](/configuration)
- Join the community for support
