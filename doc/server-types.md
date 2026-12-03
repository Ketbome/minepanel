---
title: Server Types - Minepanel | Java & Bedrock Edition Support
description: Complete guide to Minecraft server types in Minepanel - Java Edition (Vanilla, Paper, Spigot, Forge, Neoforge, Fabric, Purpur, Folia, GTNH, CurseForge modpacks) and Bedrock Edition servers with full configuration.
head:
  - - meta
    - name: keywords
      content: minecraft server types, paper server, forge server, neoforge server, fabric server, purpur server, gtnh server, bedrock server, vanilla server, spigot server, curseforge modpacks, minecraft editions
  - - meta
    - property: og:title
      content: Minecraft Server Types - Minepanel
  - - meta
    - property: og:description
      content: Configure Java Edition (Vanilla, Paper, Forge, Neoforge, Fabric, Purpur, GTNH) and Bedrock Edition servers with Minepanel.
---

# Server Types

Minepanel supports both **Java Edition** and **Bedrock Edition** servers.

```mermaid
flowchart TD
    Q{"Players use"} -->|"console, mobile"| B["Bedrock"]
    Q -->|"PC (Java)"| J{"Extras"}
    J -->|"none"| V["Vanilla"]
    J -->|"plugins"| P["Paper family"]
    J -->|"mods"| M["Mod loaders"]
    J -->|"whole pack"| K["Modpack types"]
```

![Server Type tab: edition, Minecraft version, Docker image and the server type list](/img/modes.webp)

## Server Editions

| Edition | Image                           | Default Port | Protocol | Proxy Support   |
| ------- | ------------------------------- | ------------ | -------- | --------------- |
| Java    | `itzg/minecraft-server`         | 25565        | TCP      | Yes (mc-router, or Velocity for Paper-family) |
| Bedrock | `itzg/minecraft-bedrock-server` | 19132        | TCP + UDP | No             |

## How It Works

Minepanel uses Docker images from itzg. When you create a server, it generates the appropriate Docker configuration automatically.

```mermaid
flowchart LR
    A["Minepanel UI"] -->|"saves"| S["server.json"]
    S -->|"generates"| B["docker-compose.yml"]
    B -->|"runs"| C["itzg image"]
    C --> D["Minecraft server"]
```

::: tip Documentation

- **Java:** [docker-minecraft-server docs](https://docker-minecraft-server.readthedocs.io/)
- **Bedrock:** [minecraft-bedrock-server docs](https://github.com/itzg/docker-minecraft-bedrock-server)
  :::

---

## Bedrock Edition

Minecraft Bedrock Edition server for cross-platform play (Windows 10/11, Xbox, PlayStation, Switch, iOS, Android).
For the underlying image without the panel, see [Bedrock server with Docker](/guides/bedrock-server-docker).

### Basic Setup

![Bedrock server type: version LATEST with auto update](/img/bedrock-type.webp)

| Step | Where | What |
| ---- | ----- | ---- |
| 1 | **Create Server** | Select **Bedrock** as server edition |
| 2 | **Server Type** tab | Choose version (LATEST, PREVIEW, or specific) |
| 3 | **Game**, **Access**... | Configure settings |

### Configuration Options

| Option        | Variable        | Description                   | Default            |
| ------------- | --------------- | ----------------------------- | ------------------ |
| Version       | `VERSION`       | Server version                | `LATEST`           |
| Server Name   | `SERVER_NAME`   | Server display name           | `Dedicated Server` |
| Gamemode      | `GAMEMODE`      | survival, creative, adventure | `survival`         |
| Difficulty    | `DIFFICULTY`    | peaceful, easy, normal, hard  | `easy`             |
| Allow Cheats  | `ALLOW_CHEATS`  | Enable cheats                 | `false`            |
| Max Players   | `MAX_PLAYERS`   | Maximum players               | `10`               |
| View Distance | `VIEW_DISTANCE` | Render distance               | `32`               |
| Tick Distance | `TICK_DISTANCE` | Simulation distance           | `4`                |
| Online Mode   | `ONLINE_MODE`   | Xbox Live auth required       | `true`             |
| White List    | `WHITE_LIST`    | Enable whitelist              | `false`            |

### Example Configuration

```yaml
environment:
  EULA: 'TRUE'
  VERSION: LATEST
  SERVER_NAME: 'My Bedrock Server'
  GAMEMODE: survival
  DIFFICULTY: normal
  MAX_PLAYERS: 20
  ALLOW_CHEATS: 'false'
```

### Permissions (XUIDs)

Bedrock uses Xbox User IDs (XUIDs) for permissions:

| Variable | Role |
| -------- | ---- |
| `OPS` | Operators |
| `MEMBERS` | Members |
| `VISITORS` | Visitors |

```bash
# Operators
-e OPS="1234567890,0987654321"

# Members
-e MEMBERS="1234567890"

# Visitors
-e VISITORS="1234567890"
```

::: tip Finding XUIDs
Player XUIDs are logged when they join the server. You can also use online XUID lookup tools.
:::

### Allowlist

In the server's **Access** tab, enable **Online mode** and the allowlist. Enter comma-separated
gamertags or use `gamertag:XUID` for every entry. The image rewrites `allowlist.json` from
a populated field on every start. To keep managing the native list with in-game commands,
leave the field empty. Clearing the field keeps existing entries. To revoke the last player,
clear and save the field, start the server, then run `allowlist remove "Gamertag"` in **Commands**.
Existing settings keep the panel's saved allowlist toggle when the
server restarts. Legacy compose imports recognize both `ALLOW_LIST` and `WHITE_LIST`.

**Players → Online Players → Refresh** requests a fresh count and names from the running
Bedrock console. Session history still comes from recorded joins and leaves.

**Players → Access Control** reads `allowlist.json` and the operators in `permissions.json`
even while the server is stopped. Operator IDs are shown as XUIDs, alongside the gamertag
when the allowlist supplies one.


```bash
# Enable allowlist with specific players
-e ALLOW_LIST=true
-e ALLOW_LIST_USERS="player1:1234567890,player2:0987654321"
```

### Commands

Bedrock doesn't support RCON. Commands are executed via `send-command`:

```bash
docker exec CONTAINER_NAME entrypoint-demoter --match /data send-command "gamerule dofiretick false"
```

::: warning Command Output
Open **Commands** to send a command and see its delivery status. With log permission, you can follow output in the same tab or in **Logs**.
:::

---

## Java Edition

### World Sources (Folders/ZIP/TAR)

Minepanel includes world source management in the **Worlds** tab for Java servers. It uses `WORLD`, `LEVEL`, and `FORCE_WORLD_COPY` from `itzg/docker-minecraft-server`.

![Worlds tab: local and World Library sources, level name and force world copy](/img/server-worlds.webp)

- Local world sources per server: `servers/<server-id>/worlds/`
- Global world library shared by all servers: `servers/.world/worlds/`
- Supported sources:
  - Folder containing `level.dat`
  - Archive files: `.zip`, `.tar`, `.tar.gz`, `.tgz`
- The panel checks if the target level was already copied by looking for:
  `servers/<server-id>/mc-data/<LEVEL>/level.dat`

The **Worlds** tab needs the server stopped, like every other configuration tab. Selecting a world updates the server config; the world is copied on the next start.

**→ Full guide:** [Worlds](/worlds)

You can classify worlds using subfolders (for example `minigames/`, `skyblock/`, `modded/`) in both local and global libraries.

World Library also includes a **Discover Worlds** panel:

- Search worlds in CurseForge from the UI and import them into the global library
- Import world archives from direct HTTPS URLs (`.zip`, `.tar`, `.tar.gz`, `.tgz`)
- Imported files are stored under `servers/.world/worlds/curseforge/` or `servers/.world/worlds/url/`

### World Type (level-type)

![Game tab with the world settings](/img/configuration.webp)

The world type is set in the **Game** tab via `LEVEL_TYPE`. Besides the standard
presets (default, flat, large biomes, amplified, single biome surface), Java servers
offer a **Custom** option to enter any `level-type` provided by a mod or modpack.

This is required for modpacks with their own world generation. For example, **ATM10 To
The Sky** needs `skyblockbuilder:skyblock`; without it the `itzg/docker-minecraft-server`
image rewrites `server.properties` on every start and the world regenerates as normal.

For CurseForge modpacks that ship a prebuilt world (To The Sky packs), you can also use
`CF_SET_LEVEL_FROM` (`WORLD_FILE` or `OVERRIDES`) under the CurseForge advanced options
so the modpack's bundled world is used.

### Vanilla

Basic Minecraft server without mods or plugins.

```yaml
environment:
  TYPE: VANILLA
  VERSION: 1.21.4
```

## Fabric

A lightweight modding platform alternative to Forge.

### Basic Setup

1. Select **Fabric** as server type
2. Choose your Minecraft version
3. Optionally specify loader/launcher versions

### Configuration Options

| Option           | Variable                  | Description                 | Default |
| ---------------- | ------------------------- | --------------------------- | ------- |
| Loader Version   | `FABRIC_LOADER_VERSION`   | Fabric loader version       | Latest  |
| Launcher Version | `FABRIC_LAUNCHER_VERSION` | Fabric launcher version     | Latest  |
| Custom Launcher  | `FABRIC_LAUNCHER`         | Path to custom launcher jar | -       |
| Launcher URL     | `FABRIC_LAUNCHER_URL`     | URL to custom launcher      | -       |
| Force Reinstall  | `FABRIC_FORCE_REINSTALL`  | Re-install if corrupted     | `false` |

### Example Configuration

```yaml
environment:
  TYPE: FABRIC
  VERSION: 1.21.4
  FABRIC_LOADER_VERSION: 0.13.1
  FABRIC_LAUNCHER_VERSION: 0.10.2
```

::: tip Fabric API
Most Fabric mods require the Fabric API mod. Install it easily using [Modrinth](/mods-plugins#modrinth).
:::

## Forge

The most popular mod loader with extensive mod compatibility.

### Configuration Options

| Option        | Variable        | Description        | Default            |
| ------------- | --------------- | ------------------ | ------------------ |
| Forge Version | `FORGE_VERSION` | Forge build number | Latest for version |

### Example

```yaml
environment:
  TYPE: FORGE
  VERSION: 1.20.4
  FORGE_VERSION: 43.2.0
```

## Neoforge

A free, open-source, community-oriented modding API for Minecraft.

### Configuration Options

| Option           | Variable           | Description           | Default            |
| ---------------- | ------------------ | --------------------- | ------------------ |
| Neoforge Version | `NEOFORGE_VERSION` | Neoforge build number | Latest for version |

### Example

```yaml
environment:
  TYPE: NEOFORGE
  VERSION: 1.21.1
  NEOFORGE_VERSION: 21.1.219
```

## Paper

High-performance Spigot fork with plugins support.

### Configuration Options

| Option       | Variable             | Description          | Default   |
| ------------ | -------------------- | -------------------- | --------- |
| Build        | `PAPER_BUILD`        | Specific Paper build | Latest    |
| Channel      | `PAPER_CHANNEL`      | Release channel      | `default` |
| Download URL | `PAPER_DOWNLOAD_URL` | Custom download URL  | -         |

### Example

```yaml
environment:
  TYPE: PAPER
  VERSION: 1.21.4
  PAPER_BUILD: 120
```

## Spigot

Popular plugin-based server.

### Configuration Options

| Option            | Variable              | Description         | Default |
| ----------------- | --------------------- | ------------------- | ------- |
| Download URL      | `SPIGOT_DOWNLOAD_URL` | Custom download URL | -       |
| Build from Source | `BUILD_FROM_SOURCE`   | Compile from source | `false` |

### Example

```yaml
environment:
  TYPE: SPIGOT
  VERSION: 1.20.4
```

## Bukkit

The original plugin platform.

### Configuration Options

| Option            | Variable              | Description         | Default |
| ----------------- | --------------------- | ------------------- | ------- |
| Download URL      | `BUKKIT_DOWNLOAD_URL` | Custom download URL | -       |
| Build from Source | `BUILD_FROM_SOURCE`   | Compile from source | `false` |

## Purpur

Fork of Paper with additional features.

### Configuration Options

| Option       | Variable              | Description                 | Default |
| ------------ | --------------------- | --------------------------- | ------- |
| Build        | `PURPUR_BUILD`        | Specific Purpur build       | Latest  |
| Download URL | `PURPUR_DOWNLOAD_URL` | Custom download URL         | -       |
| Flare Flags  | `USE_FLARE_FLAGS`     | Use Flare performance flags | `false` |

## Pufferfish

Paper fork focused on performance.

### Configuration Options

| Option      | Variable           | Description     | Default |
| ----------- | ------------------ | --------------- | ------- |
| Build       | `PUFFERFISH_BUILD` | Specific build  | Latest  |
| Flare Flags | `USE_FLARE_FLAGS`  | Use Flare flags | `false` |

## Folia

Experimental multi-threaded Paper fork.

### Configuration Options

| Option       | Variable             | Description     | Default   |
| ------------ | -------------------- | --------------- | --------- |
| Build        | `FOLIA_BUILD`        | Specific build  | Latest    |
| Channel      | `FOLIA_CHANNEL`      | Release channel | `default` |
| Download URL | `FOLIA_DOWNLOAD_URL` | Custom URL      | -         |

## Leaf

Another Paper fork with optimizations.

### Configuration Options

| Option | Variable     | Description    | Default |
| ------ | ------------ | -------------- | ------- |
| Build  | `LEAF_BUILD` | Specific build | Latest  |

## Custom JAR

Runs a server jar the panel does not download for you: Thermos, Mohist, Crucible, a private
fork. Pick **Custom JAR** under **Others** and set **Server JAR**. Only admins can set it,
because it decides which code runs in the container.

1. Create the server and upload the jar in **Files** (to the server folder, next to `server.properties`).
2. Set **Server JAR** to its name (`thermos.jar`) or to a path under that folder (`jars/server.jar`).
   An absolute container path or an `http(s)` URL also works.
3. Choose the Java image the jar needs in **Docker image** (`java8` for 1.7.10).

| Option     | Variable        | Description                                              | Default |
| ---------- | --------------- | -------------------------------------------------------- | ------- |
| Server JAR | `CUSTOM_SERVER` | Relative paths resolve under `/data`, the server folder | -       |

Forge-based jars such as Thermos also need their `libraries/` folder next to the jar. The
Mods and Plugins tabs are hidden for this type; manage `mods/` or `plugins/` from **Files**.

## Modrinth Modpacks

Install complete modpacks from Modrinth.

### Installation Methods

**1. Slug:**

```yaml
environment:
  TYPE: MODRINTH
  MODRINTH_MODPACK: surface-living
```

**2. URL:**

```yaml
environment:
  TYPE: MODRINTH
  MODRINTH_MODPACK: https://modrinth.com/modpack/surface-living
```

**3. URL (with version locking):**

```yaml
environment:
  TYPE: MODRINTH
  MODRINTH_MODPACK: https://modrinth.com/modpack/surface-living/version/1.2.1
```

## GT New Horizons (GTNH)

Install GT New Horizons using the dedicated **GTNH** server type.

### Recommended defaults in Minepanel

- `TYPE=GTNH`
- `GTNH_PACK_VERSION=2.8.1`
- `GTNH_DELETE_BACKUPS=false`
- `SKIP_GTNH_UPDATE_CHECK=false`
- `LEVEL_TYPE=rwg`
- `DIFFICULTY=hard`
- `ALLOW_FLIGHT=true`
- `ENABLE_COMMAND_BLOCK=true`

### GTNH options

| Option            | Variable                 | Description                                             | Default |
| ----------------- | ------------------------ | ------------------------------------------------------- | ------- |
| Pack Version      | `GTNH_PACK_VERSION`      | `latest`, `latest-dev`, or a fixed version like `2.8.1` | `2.8.1` |
| Delete Backups    | `GTNH_DELETE_BACKUPS`    | Remove config backup folders created during upgrades    | `false` |
| Skip Update Check | `SKIP_GTNH_UPDATE_CHECK` | Skip the GTNH update/install check after first install  | `false` |

### Notes

- GTNH targets Minecraft `1.7.10`
- Java `17+` is recommended
- `java25` is preferred for GTNH `2.8.0+`
- Enable `SKIP_GTNH_UPDATE_CHECK` only after the initial install if you want to freeze updates

## CurseForge Modpacks

Install complete modpacks from CurseForge.

::: warning API Key Required
You need a CurseForge API key. Get one from [CurseForge for Studios](https://console.curseforge.com/).
:::

### Installation Methods

| Method | Variables | Updates |
| ------ | --------- | ------- |
| URL (easiest) | `CF_PAGE_URL` | Follows the URL you give |
| Slug + File ID | `CF_SLUG`, `CF_FILE_ID` | Locked to that file |
| Auto-select latest | `CF_SLUG` only | Latest file |

**1. URL Method (easiest):**

```yaml
environment:
  TYPE: AUTO_CURSEFORGE
  CF_API_KEY: your_key
  CF_PAGE_URL: https://www.curseforge.com/minecraft/modpacks/all-the-mods-9/download/5464988
```

**2. Slug + File ID:**

```yaml
environment:
  TYPE: AUTO_CURSEFORGE
  CF_API_KEY: your_key
  CF_SLUG: all-the-mods-9
  CF_FILE_ID: 5464988
```

**3. Auto-select latest:**

```yaml
environment:
  TYPE: AUTO_CURSEFORGE
  CF_API_KEY: your_key
  CF_SLUG: all-the-mods-9
```

### Advanced Options

| Option             | Variable                     | Description                             | Default |
| ------------------ | ---------------------------- | --------------------------------------- | ------- |
| Force Sync         | `CF_FORCE_SYNCHRONIZE`       | Re-download even if exists              | `false` |
| Parallel Downloads | `CF_PARALLEL_DOWNLOADS`      | Concurrent downloads                    | `4`     |
| Skip Existing      | `CF_OVERRIDES_SKIP_EXISTING` | Don't overwrite files                   | `false` |
| Set Level From     | `CF_SET_LEVEL_FROM`          | World source: `WORLD_FILE`, `OVERRIDES` | -       |
| Force Include      | `CF_FORCE_INCLUDE_MODS`      | Force download specific mods            | -       |
| Exclude Mods       | `CF_EXCLUDE_MODS`            | Exclude specific mods                   | -       |

## Feed The Beast (FTBA)

Install [Feed The Beast](https://www.feed-the-beast.com/) modpacks using the dedicated **FTBA**
server type. The pack pins its own Minecraft and mod loader version, so you don't set a Minecraft
version manually. No CurseForge API key is required.

### Installation Methods

**1. Latest version:**

```yaml
environment:
  TYPE: FTBA
  FTB_MODPACK_ID: 119
```

**2. Locked to a specific version:**

```yaml
environment:
  TYPE: FTBA
  FTB_MODPACK_ID: 119
  FTB_MODPACK_VERSION_ID: 12179
```

### FTBA options

| Option             | Variable                 | Description                                                   | Default  |
| ------------------ | ------------------------ | ------------------------------------------------------------- | -------- |
| Modpack ID         | `FTB_MODPACK_ID`         | Numeric modpack ID from the pack page on `feed-the-beast.com` | required |
| Modpack Version ID | `FTB_MODPACK_VERSION_ID` | Numeric version ID; omit to always install the latest         | `latest` |

### Notes

- Find the modpack ID on the pack's page at [feed-the-beast.com](https://www.feed-the-beast.com/)
- Leave `FTB_MODPACK_VERSION_ID` empty to always install the latest available version

## Server Type Categories

| Category           | Types                                    | Use Case                                         |
| ------------------ | ---------------------------------------- | ------------------------------------------------ |
| **Bedrock**        | BEDROCK                                  | Cross-platform (consoles, mobile, Windows 10/11) |
| **Vanilla**        | VANILLA                                  | Pure Minecraft Java, no modifications            |
| **Mod Loaders**    | Forge, Neoforge, Fabric                  | Client-side mods required                        |
| **Plugin Servers** | Paper, Spigot, Purpur, Pufferfish, Folia | Server-side plugins, vanilla clients             |
| **Modpacks**       | AUTO_CURSEFORGE, Modrinth, GTNH, FTBA    | Pre-configured mod collections                   |
| **Custom**         | CUSTOM                                   | Your own server jar (Thermos, Mohist, forks)     |

The diagram at the [top of the page](#server-types) picks a category from what your players need.

---

## Next Steps

- Learn about [Mods & Plugins Management](/mods-plugins)
- See all [Configuration Options](/configuration)

## External Resources

**Java Edition:**

- [docker-minecraft-server Docs](https://docker-minecraft-server.readthedocs.io/) - Full environment variables reference
- [Server Types Reference](https://docker-minecraft-server.readthedocs.io/en/latest/types-and-platforms/) - All supported server types
- [Mod Platforms](https://docker-minecraft-server.readthedocs.io/en/latest/mods-and-plugins/) - Modrinth, CurseForge, Spiget integration

**Bedrock Edition:**

- [minecraft-bedrock-server GitHub](https://github.com/itzg/docker-minecraft-bedrock-server) - Bedrock server image
- [Bedrock Server Properties](https://minecraft.wiki/w/Server.properties#Bedrock_Edition) - All configuration options
