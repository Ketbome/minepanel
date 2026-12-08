import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DataSource } from 'typeorm';
import { DatabasePersistenceService } from 'src/database/database-persistence.service';
import { ItemDelivery } from './item-delivery.entity';
import { ItemDeliveriesService } from './item-deliveries.service';

describe('offline item deliveries', () => {
  let directory: string;
  let db: DataSource;
  let service: ItemDeliveriesService;
  const online = jest.fn();
  const give = jest.fn();
  const sender = jest.fn();
  const permission = jest.fn();
  const id = 'a'.repeat(32);
  const command = 'give Steve minecraft:diamond_axe[minecraft:enchantments={efficiency:10}] 1';
  const collect = () => service['collect']();
  const open = async () => {
    db = await new DataSource({ type: 'sqljs', entities: [ItemDelivery], location: path.join(directory, 'test.db'), synchronize: true }).initialize();
    const rows = db.getRepository(ItemDelivery);
    service = new ItemDeliveriesService(rows, { readConfig: async () => ({ edition: 'JAVA', rconPort: '25575' }) } as any,
      { getOnlinePlayers: online, runJavaCommandOnce: give } as any, new DatabasePersistenceService(db),
      { getUserById: sender } as any, { canAccessServer: permission, canUsePermission: permission } as any);
  };
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'minepanel-deliveries-'));
    online.mockReset().mockResolvedValue({ players: [] });
    give.mockReset().mockResolvedValue({ success: true, output: 'Gave 1 [Diamond Axe] to Steve' });
    sender.mockReset().mockResolvedValue({ id: 1, isActive: true });
    permission.mockReset().mockReturnValue(true);
    await open();
  });
  afterEach(async () => {
    await db.destroy();
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('persists offline, deduplicates retries and dispatches once on login', async () => {
    await Promise.all([service.enqueue('s', 1, id, command), service.enqueue('s', 1, id, command)]);
    await collect();
    expect(give).not.toHaveBeenCalled();
    await db.destroy();
    await open();
    expect(await service.list('s', 'steve')).toHaveLength(1);
    await expect(service.enqueue('s', 1, id, command.replace('Steve', 'Alex'))).rejects.toThrow();
    online.mockResolvedValue({ players: ['STEVE'] });
    await Promise.all([collect(), collect()]);
    expect(give).toHaveBeenCalledTimes(1);
    expect(give).toHaveBeenCalledWith('s', command, '25575', undefined);
    expect((await service.list('s', 'Steve'))[0].status).toBe('delivered');
  });

  it('keeps an ambiguous outcome out of the queue even across a restart', async () => {
    await service.enqueue('s', 1, id, command);
    online.mockResolvedValue({ players: ['Steve'] });
    give.mockResolvedValue({ success: false, output: '' });
    await collect();
    await db.destroy();
    await open();
    await collect();
    expect((await service.list('s', 'Steve'))[0].status).toBe('unconfirmed');
    expect(give).toHaveBeenCalledTimes(1);
  });

  it('requeues a confirmed disconnect and blocks a sender who lost access', async () => {
    await service.enqueue('s', 1, id, command);
    online.mockResolvedValue({ players: ['Steve'] });
    give.mockResolvedValue({ success: true, output: 'No player was found' });
    await collect();
    expect((await service.list('s', 'Steve'))[0].status).toBe('pending');
    permission.mockReturnValue(false);
    await collect();
    expect((await service.list('s', 'Steve'))[0].status).toBe('blocked');
    expect(give).toHaveBeenCalledTimes(1);
  });

  it('blocks a queued delivery after account deactivation', async () => {
    await service.enqueue('s', 1, id, command);
    online.mockResolvedValue({ players: ['Steve'] });
    sender.mockResolvedValue({ id: 1, isActive: false });
    await collect();
    expect(give).not.toHaveBeenCalled();
    expect((await service.list('s', 'Steve'))[0].status).toBe('blocked');
  });

  it('does not acknowledge an enqueue rolled back before the durable flush', async () => {
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    const persistence = service['persistence'];
    const flush = persistence.flushRequired.bind(persistence);
    jest.spyOn(persistence, 'flushRequired').mockImplementationOnce(async () => {
      await runner.rollbackTransaction();
      await flush();
    });
    await expect(service.enqueue('s', 1, id, command)).rejects.toThrow('Could not persist item delivery');
    expect(await service.list('s', 'Steve')).toEqual([]);
    expect((await service.enqueue('s', 1, id, command)).id).toBe(id);
  });

  it('skips dispatch when a concurrent transaction rolls back the claim before persistence', async () => {
    await service.enqueue('s', 1, id, command);
    online.mockResolvedValue({ players: ['Steve'] });
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    const persistence = service['persistence'];
    const flush = persistence.flushRequired.bind(persistence);
    jest.spyOn(persistence, 'flushRequired').mockImplementationOnce(async () => {
      await runner.rollbackTransaction();
      await flush();
    });
    await collect();
    expect(give).not.toHaveBeenCalled();
    expect((await service.list('s', 'Steve'))[0].status).toBe('pending');
  });

  it('rejects arbitrary commands, selectors and invalid server ids', async () => {
    for (const text of ['say hi', 'give @a minecraft:diamond 4', command + '\nstop', 'give Steve minecraft:diamond 65']) {
      await expect(service.enqueue('s', 1, id, text)).rejects.toThrow();
    }
    await expect(service.enqueue('../s', 1, id, command)).rejects.toThrow();
    expect(await service.list('s', 'Steve')).toEqual([]);
  });
});
