import { ServerConfig } from '../dto/server-config.model';
import { BedrockServerStrategy } from './bedrock-server.strategy';

describe('BedrockServerStrategy', () => {
  const strategy = new BedrockServerStrategy();

  it('should include LEVEL_NAME when worldLevelName is configured', () => {
    const env = strategy.buildEnvironment({
      id: 'bedrock-test',
      edition: 'BEDROCK',
      serverType: 'VANILLA',
      serverName: 'Bedrock Test',
      difficulty: 'normal',
      maxPlayers: '10',
      onlineMode: true,
      gameMode: 'survival',
      viewDistance: '10',
      worldLevelName: 'world',
    } as ServerConfig);

    expect(env.LEVEL_NAME).toBe('world');
  });

  it('uses the current Bedrock allowlist switch, preserving native lists unless players are configured', () => {
    const config = { whiteList: true } as ServerConfig;
    const native = strategy.buildEnvironment(config);
    expect(native.ALLOW_LIST).toBe('true');
    expect(native).not.toHaveProperty('ALLOW_LIST_USERS');
    expect(native).not.toHaveProperty('WHITE_LIST');
    expect(strategy.buildEnvironment({ ...config, whitelistPlayers: ' Alex One:25100000000000000 ' }).ALLOW_LIST_USERS).toBe('Alex One:25100000000000000');
    const disabled = strategy.buildEnvironment({ ...config, whiteList: false, whitelistPlayers: 'Alex One' });
    expect(disabled.ALLOW_LIST).toBe('false');
    expect(disabled).not.toHaveProperty('ALLOW_LIST_USERS');
    expect(strategy.buildEnvironment({ ...config, envVars: 'ALLOW_LIST=false' }).ALLOW_LIST).toBe('false');
  });

  it('should keep a custom env var whose value contains an equals sign', () => {
    const env = strategy.buildEnvironment({
      id: 'bedrock-test',
      edition: 'BEDROCK',
      serverType: 'VANILLA',
      serverName: 'Bedrock Test',
      difficulty: 'normal',
      maxPlayers: '10',
      onlineMode: true,
      gameMode: 'survival',
      viewDistance: '10',
      envVars: 'SOME_FLAG=-Dfoo=bar=baz',
    } as ServerConfig);

    expect(env.SOME_FLAG).toBe('-Dfoo=bar=baz');
  });

  it('should default to the NetherNet transport and let a custom env var override it', () => {
    const config = {
      id: 'bedrock-test',
      edition: 'BEDROCK',
      serverType: 'VANILLA',
      serverName: 'Bedrock Test',
      difficulty: 'normal',
      maxPlayers: '10',
      onlineMode: true,
      gameMode: 'survival',
      viewDistance: '10',
    } as ServerConfig;

    expect(strategy.buildEnvironment(config).TRANSPORT).toBe('nethernet');
    expect(strategy.buildEnvironment({ ...config, envVars: 'TRANSPORT=raknet' }).TRANSPORT).toBe('raknet');
  });
});
