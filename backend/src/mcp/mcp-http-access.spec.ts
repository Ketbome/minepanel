import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, DiscoveryModule } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { getRepositoryToken, TypeOrmModule } from '@nestjs/typeorm';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/server';
import request from 'supertest';
import { Repository } from 'typeorm';
import { ApiTokensService } from 'src/auth/api-tokens.service';
import { ApiToken } from 'src/auth/entities/api-token.entity';
import { JwtAuthGuard } from 'src/auth/guards/auth.guard';
import { DockerComposeService } from 'src/docker-compose/docker-compose.service';
import { ServerManagementController } from 'src/server-management/server-management.controller';
import { ServerManagementService } from 'src/server-management/server-management.service';
import { DEFAULT_USER_PERMISSIONS } from 'src/users/access-control.types';
import { Users } from 'src/users/entities/users.entity';
import { AccessControlService } from 'src/users/services/access-control.service';
import { UsersService } from 'src/users/services/users.service';
import { McpCatalogService } from './mcp-catalog.service';
import { McpController } from './mcp.controller';
import { McpService } from './mcp.service';

describe('API token access over REST and MCP HTTP', () => {
  let app: INestApplication;
  let users: Repository<Users>;
  let tokens: ApiTokensService;
  let owner: Users;
  let credential: Awaited<ReturnType<ApiTokensService['create']>>;
  const startServer = jest.fn();
  const basePath = '/panel';
  const auth = () => `Bearer ${credential.token}`;
  const serverPath = (id: string) => `/servers/${id}`;

  const restRead = (id: string) => request(app.getHttpServer()).get(basePath + serverPath(id)).set('Authorization', auth());
  const rpc = (method: string, params: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post(basePath + '/mcp')
      .set('Authorization', auth())
      .set('Accept', 'application/json, text/event-stream')
      .set('MCP-Protocol-Version', LATEST_PROTOCOL_VERSION)
      .send({ jsonrpc: '2.0', id: 1, method, params });
  const callTool = (name: string, args: Record<string, unknown>) => rpc('tools/call', { name, arguments: args });
  const mcpRead = (id: string) => callTool('call_endpoint', { method: 'GET', path: serverPath(id) });

  beforeAll(async () => {
    const config = new ConfigService({ basePath });
    const module = await Test.createTestingModule({
      imports: [
        DiscoveryModule,
        TypeOrmModule.forRoot({ type: 'sqljs', entities: [Users, ApiToken], synchronize: true }),
        TypeOrmModule.forFeature([Users, ApiToken]),
      ],
      controllers: [ServerManagementController, McpController],
      providers: [
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: ConfigService, useValue: config },
        { provide: DockerComposeService, useValue: { getServerConfig: (id: string) => ({ id }) } },
        { provide: ServerManagementService, useValue: { startServer } },
        UsersService,
        AccessControlService,
        ApiTokensService,
        McpService,
        McpCatalogService,
      ],
    })
      // Dependencies of unrelated server and account operations are idle in this fixture.
      .useMocker(() => ({}))
      .compile();

    app = module.createNestApplication();
    app.setGlobalPrefix(basePath);
    await app.listen(0, '127.0.0.1');
    config.set('backendPort', app.getHttpServer().address().port);
    users = app.get(getRepositoryToken(Users));
    tokens = app.get(ApiTokensService);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await users.clear();
    owner = await users.save(users.create({
      username: 'operator',
      isActive: true,
      permissions: { ...DEFAULT_USER_PERMISSIONS, useApiTokens: true },
      serverAccess: ['lobby', 'survival', 'creative'],
    }));
    credential = await tokens.create(owner, {
      name: 'monitor', readOnly: true, permissions: {}, serverAccess: ['lobby', 'survival'],
    });
  });

  it('negotiates the protocol and advertises read tools for a read-only client', async () => {
    const handshake = await rpc('initialize', {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'acceptance-test', version: '1' },
    }).expect(200);
    expect(handshake.body.result).toMatchObject({ protocolVersion: LATEST_PROTOCOL_VERSION, serverInfo: { name: 'minepanel' } });

    const catalog = await rpc('tools/list', {}).expect(200);
    const tools = catalog.body.result.tools.map((tool: { name: string }) => tool.name);
    expect(tools).toContain('list_servers');
    expect(tools).not.toContain('start_server');
  });

  it('serves scoped reads over both interfaces and immediately applies changes to owner access', async () => {
    const expectReadable = async (id: string) => {
      await restRead(id).expect(200, { id });
      const { body } = await mcpRead(id).expect(200);
      expect(JSON.parse(body.result.content[0].text)).toEqual({ id });
    };
    const expectDenied = async (id: string) => {
      await restRead(id).expect(403);
      const { body } = await mcpRead(id).expect(200);
      expect(body.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('403') }] });
    };

    await expectReadable('survival');
    await expectDenied('creative');
    await users.update(owner.id, { serverAccess: ['lobby', 'creative'] });
    await expectDenied('survival');
    await expectReadable('lobby');
  });

  it('rejects writes to an allowed server through REST and the MCP tool interface', async () => {
    await request(app.getHttpServer()).post(basePath + '/servers/lobby/start').set('Authorization', auth()).expect(403);
    const { body } = await callTool('start_server', { serverId: 'lobby' }).expect(200);
    expect(body.error).toMatchObject({ code: -32602, message: expect.stringContaining('start_server') });
    const generic = await callTool('call_endpoint', { method: 'POST', path: '/servers/lobby/start' }).expect(200);
    expect(generic.body.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('Invalid arguments') }] });
    expect(startServer).not.toHaveBeenCalled();
  });

  it('rejects a revoked credential on the next REST and MCP requests', async () => {
    await restRead('lobby').expect(200);
    const { body } = await mcpRead('lobby').expect(200);
    expect(JSON.parse(body.result.content[0].text)).toEqual({ id: 'lobby' });
    await tokens.revoke(owner, credential.id);
    await restRead('lobby').expect(401);
    await mcpRead('lobby').expect(401);
  });
});
