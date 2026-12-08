import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs-extra';
import * as os from 'node:os';
import * as path from 'node:path';
import * as yaml from 'js-yaml';
import { DockerComposeService } from './docker-compose.service';
import { ServerStoreService } from './server-store.service';
import { InstanceSettingsService } from 'src/settings/instance-settings.service';

jest.mock('node:child_process', () => ({
  exec: jest.fn((_: string, callback: (error: Error | null, result: { stdout: string; stderr: string }) => void) => {
    callback(null, { stdout: '', stderr: '' });
  }),
}));

// The index is a cache, so what matters is that it can never disagree with the
// per-server files for long. These run against a real directory.
describe('server index reconciliation', () => {
  let service: DockerComposeService;
  let store: ServerStoreService;
  let serversDir: string;

  const writeServer = async (id: string, overrides: Record<string, unknown> = {}) => {
    await fs.ensureDir(path.join(serversDir, id));
    await fs.writeJson(path.join(serversDir, id, 'server.json'), {
      id,
      edition: 'JAVA',
      serverType: 'VANILLA',
      serverName: `${id} name`,
      port: '25565',
      ...overrides,
    });
  };

  const writeComposeOnlyServer = async (id: string) => {
    await fs.ensureDir(path.join(serversDir, id));
    await fs.writeFile(
      path.join(serversDir, id, 'docker-compose.yml'),
      yaml.dump({
        services: {
          mc: {
            image: 'itzg/minecraft-server:latest',
            environment: { ID_MANAGER: id, TYPE: 'VANILLA', SERVER_NAME: 'Imported', SPAWN_PROTECTION: '16' },
            ports: ['25580:25565'],
            volumes: ['./mc-data:/data'],
          },
        },
      }),
    );
  };

  const indexIds = async () => ((await store.readIndex()) ?? []).map((entry) => entry.id);

  beforeEach(async () => {
    serversDir = await fs.mkdtemp(path.join(os.tmpdir(), 'minepanel-index-'));

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DockerComposeService,
        ServerStoreService,
        { provide: InstanceSettingsService, useValue: { getNetwork: async () => ({ publicIp: null, lanIp: null }) } },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) => {
              if (key === 'serversDir') return serversDir;
              if (key === 'serversHostDir') return serversDir;
              return null;
            },
          },
        },
      ],
    }).compile();

    service = module.get(DockerComposeService);
    store = module.get(ServerStoreService);
  });

  afterEach(async () => {
    await fs.remove(serversDir);
  });

  it('builds the index from the folders when it does not exist yet', async () => {
    await writeServer('alpha');
    await writeServer('beta');

    const index = await service.getServerIndex();

    expect(index.map((entry) => entry.id)).toEqual(['alpha', 'beta']);
    expect(await indexIds()).toEqual(['alpha', 'beta']);
  });

  it('rebuilds the index instead of failing when it is corrupt', async () => {
    await writeServer('alpha');
    await fs.writeFile(path.join(serversDir, 'servers.json'), 'not json at all');

    const index = await service.getServerIndex();

    expect(index.map((entry) => entry.id)).toEqual(['alpha']);
  });

  it('drops entries whose folder was deleted by hand', async () => {
    await writeServer('alpha');
    await writeServer('beta');
    await service.getServerIndex();

    await fs.remove(path.join(serversDir, 'beta'));

    expect((await service.getServerIndex()).map((entry) => entry.id)).toEqual(['alpha']);
  });

  it('picks up a folder that was copied in by hand', async () => {
    await writeServer('alpha');
    await service.getServerIndex();

    await writeServer('copied');

    expect((await service.getServerIndex()).map((entry) => entry.id)).toEqual(['alpha', 'copied']);
  });

  it('lets server.json win when the index disagrees with it', async () => {
    await writeServer('alpha', { serverName: 'real name', port: '25599' });
    await writeServer('beta');
    // Simulate an index left behind by an interrupted write.
    await store.writeIndex([
      { id: 'alpha', serverName: 'stale name', port: '11111' },
      { id: 'ghost', serverName: 'server that no longer exists' },
    ]);

    const index = await service.getServerIndex();
    const alpha = index.find((entry) => entry.id === 'alpha');

    expect(alpha?.serverName).toBe('real name');
    expect(alpha?.port).toBe('25599');
    expect(index.map((entry) => entry.id)).toEqual(['alpha', 'beta']);
  });

  it('derives active from disk rather than from the stored index', async () => {
    await writeServer('alpha');
    await fs.ensureDir(path.join(serversDir, 'alpha', 'mc-data'));
    await writeServer('beta');

    const index = await service.getServerIndex();

    expect(index.find((entry) => entry.id === 'alpha')?.active).toBe(true);
    expect(index.find((entry) => entry.id === 'beta')?.active).toBe(false);
    // and it is never written to servers.json
    expect(((await store.readIndex()) ?? []).every((entry) => entry.active === undefined)).toBe(true);
  });

  describe('importing pre-1.12 servers', () => {
    it('parses the compose file once and keeps the result as server.json', async () => {
      await writeComposeOnlyServer('legacy');

      const config = await service.getServerConfig('legacy');

      expect(config?.serverName).toBe('Imported');
      expect(config?.spawnProtection).toBe('16');
      expect(await fs.pathExists(store.getConfigPath('legacy'))).toBe(true);
    });

    it('reads the stored config on the next call instead of the compose file', async () => {
      await writeComposeOnlyServer('legacy');
      await service.getServerConfig('legacy');

      // If the compose file were still the source of truth, this edit would win.
      await fs.remove(path.join(serversDir, 'legacy', 'docker-compose.yml'));

      expect((await service.getServerConfig('legacy'))?.serverName).toBe('Imported');
    });

    it('includes imported servers in the index', async () => {
      await writeComposeOnlyServer('legacy');
      await writeServer('modern');

      expect((await service.getServerIndex()).map((entry) => entry.id)).toEqual(['legacy', 'modern']);
    });

    // The strongest guard on the migration: if importing a compose file loses a
    // field, regenerating from the imported config produces a different file.
    describe.each([
      [
        'a java server',
        {
          serverName: 'Round Trip',
          // Written as `$$` in the compose file; the import must read it back as one dollar.
          motd: 'VIP for $5 ${HOME}',
          maxPlayers: '42',
          difficulty: 'hard',
          spawnProtection: '16',
          seed: '998877',
          enableRcon: true,
          rconPort: '25575',
          rconPassword: 'secret',
          envVars: 'CUSTOM_FLAG=-Dfoo=bar=baz',
          useProxy: false,
          useAutoScale: false,
          proxyHostname: 'lobby',
        },
      ],
      [
        'a bedrock server',
        {
          edition: 'BEDROCK' as const,
          serverName: 'Bedrock Trip',
          gameMode: 'creative',
          seed: '12345',
          serverPortV6: '19133',
          allowCheats: true,
          tickDistance: '6',
          maxThreads: '4',
          defaultPlayerPermissionLevel: 'operator' as const,
        },
      ],
      [
        'a server with backups enabled',
        {
          serverName: 'Backed Up',
          enableBackup: true,
          backupInterval: '12h',
          backupMethod: 'restic',
          resticRepository: 's3:https://example.com/bucket',
          resticPassword: 'restic-secret',
          backupExcludes: '*.jar,cache',
        },
      ],
      [
        'a modpack server',
        {
          serverName: 'Modpack',
          serverType: 'AUTO_CURSEFORGE' as const,
          cfMethod: 'slug',
          cfSlug: 'all-the-mods-9',
          cfFilenameMatcher: '1.20.1',
          initMemory: '8G',
          maxMemory: '12G',
        },
      ],
      [
        'a proxied java server',
        {
          serverName: 'Proxied',
          useProxy: true,
          proxyHostname: 'survival',
          extraPorts: ['24454:24454/udp'],
        },
      ],
    ])('%s', (_label, overrides) => {
      it('regenerates a byte-identical compose file after a round-trip through the import', async () => {
        const proxied = (overrides as { useProxy?: boolean }).useProxy === true;

        await service.createServer('roundtrip', overrides as never, proxied);
        const before = await fs.readFile(path.join(serversDir, 'roundtrip', 'docker-compose.yml'), 'utf8');

        // Drop the stored config so the next read has to import from the compose.
        await fs.remove(store.getConfigPath('roundtrip'));
        const imported = await service.getServerConfig('roundtrip');
        await service.generateDockerComposeFile(imported as never, proxied);

        const after = await fs.readFile(path.join(serversDir, 'roundtrip', 'docker-compose.yml'), 'utf8');
        expect(after).toBe(before);
      });
    });

    // Writing defaults here would replace a server's real settings with blanks,
    // and the compose file would already have been overwritten by then.
    it('refuses to import a server whose compose file cannot be parsed', async () => {
      await fs.ensureDir(path.join(serversDir, 'broken'));
      await fs.writeFile(path.join(serversDir, 'broken', 'docker-compose.yml'), 'services: [this is not: valid yaml');

      expect(await service.getServerConfig('broken')).toBeNull();
      expect(await fs.pathExists(store.getConfigPath('broken'))).toBe(false);
    });

    it('refuses to import a compose file with no mc service', async () => {
      await fs.ensureDir(path.join(serversDir, 'headless'));
      await fs.writeFile(path.join(serversDir, 'headless', 'docker-compose.yml'), yaml.dump({ services: { other: {} } }));

      expect(await service.getServerConfig('headless')).toBeNull();
      expect(await fs.pathExists(store.getConfigPath('headless'))).toBe(false);
    });

    it('returns null for a folder that has neither file', async () => {
      await fs.ensureDir(path.join(serversDir, 'empty'));

      expect(await service.getServerConfig('empty')).toBeNull();
    });
  });

  describe('migrating a pre-1.12 install at startup', () => {
    it('imports every server without waiting for someone to open the dashboard', async () => {
      await writeComposeOnlyServer('one');
      await writeComposeOnlyServer('two');

      const result = await service.migrateServersToStore();

      expect(result.imported.sort()).toEqual(['one', 'two']);
      expect(result.failed).toEqual([]);
      expect(await fs.pathExists(store.getConfigPath('one'))).toBe(true);
    });

    it('leaves servers that were already migrated alone', async () => {
      await writeServer('modern');

      const result = await service.migrateServersToStore();

      expect(result.alreadyStored).toEqual(['modern']);
      expect(result.imported).toEqual([]);
    });

    it('does not overwrite a stored config with one re-read from the compose file', async () => {
      await writeServer('modern', { serverName: 'edited by hand' });
      await fs.writeFile(path.join(serversDir, 'modern', 'docker-compose.yml'), yaml.dump({
        services: { mc: { image: 'itzg/minecraft-server:latest', environment: { SERVER_NAME: 'stale' } } },
      }));

      await service.migrateServersToStore();

      expect((await service.getServerConfig('modern'))?.serverName).toBe('edited by hand');
    });

    it('reports the servers it could not migrate and keeps going', async () => {
      await writeComposeOnlyServer('good');
      await fs.ensureDir(path.join(serversDir, 'broken'));
      await fs.writeFile(path.join(serversDir, 'broken', 'docker-compose.yml'), 'services: [not: valid');

      const result = await service.migrateServersToStore();

      expect(result.imported).toEqual(['good']);
      expect(result.failed).toEqual(['broken']);
    });

    it('is safe to run twice', async () => {
      await writeComposeOnlyServer('one');

      await service.migrateServersToStore();
      const second = await service.migrateServersToStore();

      expect(second.imported).toEqual([]);
      expect(second.alreadyStored).toEqual(['one']);
    });

    it('leaves the index matching what migrated', async () => {
      await writeComposeOnlyServer('one');
      await writeServer('two');

      await service.migrateServersToStore();

      expect(((await store.readIndex()) ?? []).map((entry) => entry.id)).toEqual(['one', 'two']);
    });
  });

  describe('creating a server', () => {
    it('refuses an id whose folder already holds a stored config', async () => {
      await writeServer('taken');

      await expect(service.createServer('taken', {})).rejects.toThrow(/ya existe/);
    });

    it('refuses an id that only has a compose file, so pre-1.12 servers are not overwritten', async () => {
      await writeComposeOnlyServer('legacy');

      await expect(service.createServer('legacy', {})).rejects.toThrow(/ya existe/);
    });

    it('writes both the stored config and the compose file for a new server', async () => {
      await service.createServer('fresh', { serverName: 'Fresh' });

      expect(await fs.pathExists(store.getConfigPath('fresh'))).toBe(true);
      expect(await fs.pathExists(path.join(serversDir, 'fresh', 'docker-compose.yml'))).toBe(true);
      expect((await service.getServerConfig('fresh'))?.serverName).toBe('Fresh');
    });

    it('keeps updates in the stored config', async () => {
      await service.createServer('fresh', { serverName: 'Fresh' });

      await service.updateServerConfig('fresh', { motd: 'changed', maxPlayers: '99' });

      const stored = await store.readConfig('fresh');
      expect(stored?.motd).toBe('changed');
      expect(stored?.maxPlayers).toBe('99');
      expect(stored?.serverName).toBe('Fresh');
    });

    it('keeps a Mod Watch update queued during compose generation', async () => {
      await service.createServer('fresh', {});
      const index = await service.getServerIndex();
      let modWatchWrite: Promise<unknown>;
      jest.spyOn(service, 'getServerIndex').mockImplementationOnce(async () => {
        modWatchWrite = store.updateConfig('fresh', (config) => {
          config.modNotes = { sodium: 'checked' };
        });
        return index;
      });

      await service.updateServerConfig('fresh', { motd: 'changed' });
      await modWatchWrite;

      expect(await store.readConfig('fresh')).toMatchObject({ motd: 'changed', modNotes: { sodium: 'checked' } });
    });

    it('returns the assigned port on creation and update when auto-stop is enabled', async () => {
      await service.createServer('occupied', { port: '25565' });
      const created = await service.createServer('fresh', { port: '25565', enableAutoStop: true });
      expect(created.port).toBe('25566');

      const updated = await service.updateServerConfig('fresh', { port: '25565' });
      expect(updated?.port).toBe('25566');
      expect((await store.readConfig('fresh'))?.port).toBe('25566');
      const compose = yaml.load(await fs.readFile(path.join(serversDir, 'fresh', 'docker-compose.yml'), 'utf8')) as any;
      expect(compose.services.mc.ports).toContain('25566:25565');
    });

    it('imports a legacy server before applying its first configuration update', async () => {
      await writeComposeOnlyServer('legacy');
      const updated = await service.updateServerConfig('legacy', { motd: 'updated' });
      expect(updated).toMatchObject({ serverName: 'Imported', motd: 'updated', serverExists: true });
      expect(await store.readConfig('legacy')).toMatchObject({ motd: 'updated' });
    });

    it('ignores an id in the update body, so it cannot redirect the write to another server', async () => {
      await service.createServer('fresh', { serverName: 'Fresh' });
      await service.createServer('victim', { serverName: 'Victim' });

      const updated = await service.updateServerConfig('fresh', { id: 'victim', motd: 'hijack' } as any);

      expect(updated?.id).toBe('fresh');
      expect((await store.readConfig('fresh'))?.motd).toBe('hijack');
      expect((await store.readConfig('victim'))?.motd).not.toBe('hijack');
    });
  });

  // This is what makes server.json the source of truth rather than just a second
  // copy: the compose file is rebuilt from it right before the server runs.
  describe('refreshing the compose file from the stored config', () => {
    it('escapes Compose interpolation in panel values but not in admin snippets', async () => {
      await service.createServer('fresh', { motd: '${JWT_SECRET}', composeSnippets: [{ target: 'mc', yaml: 'labels:\n  owner: ${USER}' }] } as any);

      const raw = await fs.readFile(path.join(serversDir, 'fresh', 'docker-compose.yml'), 'utf8');
      const compose = yaml.load(raw) as any;
      expect(compose.services.mc.environment.MOTD).toBe('$${JWT_SECRET}');
      expect(compose.services.mc.labels.owner).toBe('${USER}');
    });

    it('discards hand edits to the generated compose file', async () => {
      await service.createServer('fresh', { serverName: 'Fresh', motd: 'from the panel' });
      const composePath = path.join(serversDir, 'fresh', 'docker-compose.yml');
      await fs.writeFile(composePath, 'services:\n  mc:\n    image: tampered\n');

      await service.refreshComposeFile('fresh', false);

      const compose = yaml.load(await fs.readFile(composePath, 'utf8')) as any;
      expect(compose.services.mc.image).not.toBe('tampered');
      expect(compose.services.mc.environment.MOTD).toBe('from the panel');
    });

    it('applies a change written straight into server.json', async () => {
      await service.createServer('fresh', { serverName: 'Fresh' });
      const stored = await store.readConfig('fresh');
      await store.writeConfig({ ...stored, motd: 'edited in server.json' } as never);

      await service.refreshComposeFile('fresh', false);

      const compose = yaml.load(await fs.readFile(path.join(serversDir, 'fresh', 'docker-compose.yml'), 'utf8')) as any;
      expect(compose.services.mc.environment.MOTD).toBe('edited in server.json');
    });

    // Reassigning the port here would silently move a server that the UI still
    // shows on the old one.
    it('keeps the stored port instead of reallocating it', async () => {
      await service.createServer('a', {});
      await service.createServer('b', {});
      const portBefore = (await store.readConfig('b'))?.port;

      await service.refreshComposeFile('b', false);

      expect((await store.readConfig('b'))?.port).toBe(portBefore);
      const compose = yaml.load(await fs.readFile(path.join(serversDir, 'b', 'docker-compose.yml'), 'utf8')) as any;
      expect(compose.services.mc.ports[0]).toBe(`${portBefore}:25565`);
    });

    it('reports failure instead of throwing when the server does not exist', async () => {
      expect(await service.refreshComposeFile('missing', false)).toBe(false);
    });
  });
});
