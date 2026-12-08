import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { DatabasePersistenceService } from 'src/database/database-persistence.service';
import { ServerStoreService } from 'src/docker-compose/server-store.service';
import { ServerManagementService } from 'src/server-management/server-management.service';
import { AccessControlService } from 'src/users/services/access-control.service';
import { UsersService } from 'src/users/services/users.service';
import { ItemDelivery } from './item-delivery.entity';

const fields = { id: true, player: true, item: true, count: true, status: true, createdAt: true } as const;
const publicRow = ({ id, player, item, count, status, createdAt }: ItemDelivery) => ({ id, player, item, count, status, createdAt });

// Accept the item creator's single-target give, including pre-1.13 trailing NBT.
function parseGive(command: string) {
  const match = /^give ([A-Za-z0-9_]{1,16}) ([a-z0-9_.-]+:[a-z0-9_./-]+)(?:\[[^\s]+\]|\{[^\s]+\})? ([1-9]\d?)(?: 0 \{[^\s]+\})?$/.exec(command);
  if (!match || Array.from(command).some((c) => c.charCodeAt(0) < 32) || Number(match[3]) > 64) throw new BadRequestException('Invalid item delivery');
  return { player: match[1], item: match[2], count: Number(match[3]) };
}

@Injectable()
export class ItemDeliveriesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ItemDeliveriesService.name);
  private readonly deleting = new Set<string>();
  private readonly work = new Map<string, Promise<unknown>>();
  private poll?: Promise<void>;
  private timer?: NodeJS.Timeout;
  private unregister?: () => void;

  constructor(
    @InjectRepository(ItemDelivery) private readonly rows: Repository<ItemDelivery>,
    private readonly store: ServerStoreService,
    private readonly management: ServerManagementService,
    private readonly persistence: DatabasePersistenceService,
    private readonly users: UsersService,
    private readonly access: AccessControlService,
  ) {}

  onModuleInit() {
    this.unregister = this.management.registerDeletionGuard(async (id) => {
      this.deleting.add(id);
      await this.work.get(id)?.catch(() => undefined);
      return () => { this.deleting.delete(id); };
    });
    this.timer = setInterval(() => {
      this.poll ??= this.collect().catch(() => this.logger.warn('Could not read item delivery queue')).finally(() => { this.poll = undefined; });
    }, 10_000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    this.unregister?.();
    await this.poll;
    await Promise.allSettled(this.work.values());
  }

  private async serialized<T>(id: string, operation: () => Promise<T>): Promise<T> {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new BadRequestException('Invalid server ID');
    if (this.deleting.has(id)) throw new ConflictException('Server deletion in progress');
    const before = this.work.get(id);
    const active = Promise.resolve(before).catch(() => undefined).then(operation);
    this.work.set(id, active);
    try { return await active; }
    finally { if (this.work.get(id) === active) this.work.delete(id); }
  }

  async enqueue(serverId: string, userId: number, id: string, command: string) {
    const item = parseGive(command);
    return this.serialized(serverId, async () => {
      const config = await this.store.readConfig(serverId);
      if (!config) throw new NotFoundException('Server not found');
      if (config.edition === 'BEDROCK') throw new BadRequestException('Item delivery requires Java');
      const existing = await this.rows.findOneBy({ id });
      if (existing && (existing.serverId !== serverId || existing.command !== command || existing.userId !== userId)) throw new ConflictException();
      if (!existing) await this.rows.save(this.rows.create({ id, command, serverId, userId, ...item, status: 'pending' }));
      await this.persistence.flushRequired();
      // A write sharing sql.js's connection can be rolled back before the flush runs.
      const persisted = await this.rows.findOneBy({ id, serverId, userId, command });
      if (!persisted) throw new ServiceUnavailableException('Could not persist item delivery');
      return publicRow(persisted);
    });
  }

  async list(serverId: string, player: string) {
    return this.rows.find({ select: fields, where: { serverId, player }, order: { createdAt: 'DESC', id: 'DESC' }, take: 30 });
  }

  private async collect() {
    const servers = await this.rows.createQueryBuilder('d').select('d.serverId', 'id').distinct(true).where('d.status = :status', { status: 'pending' }).getRawMany<{ id: string }>();
    for (const { id } of servers) {
      try { await this.serialized(id, () => this.processServer(id)); }
      catch { this.logger.warn(`Could not process item deliveries for ${id}`); }
    }
  }

  private async processServer(serverId: string) {
    const config = await this.store.readConfig(serverId);
    if (!config?.rconPort || config.edition === 'BEDROCK') return;
    const { rconPort, rconPassword } = config;
    const { players } = await this.management.getOnlinePlayers(serverId, rconPort, rconPassword);
    if (!players.length) return;
    const online = new Set(players.map((name) => name.toLowerCase()));
    for (const row of await this.rows.find({ where: { serverId, status: 'pending' }, order: { createdAt: 'ASC' } })) {
      if (!online.has(row.player.toLowerCase())) continue;
      const user = await this.users.getUserById(row.userId);
      if (!user?.isActive || !this.access.canAccessServer(user, serverId) || !this.access.canUsePermission(user, 'useConsole')) {
        await this.rows.update(row.id, { status: 'blocked' });
        continue;
      }
      // Persist uncertainty BEFORE sending. After a crash or timeout, never replay a possibly delivered item.
      const claim = await this.rows.update({ id: row.id, status: 'pending' }, { status: 'unconfirmed' });
      if (!claim.affected) continue;
      try { await this.persistence.flushRequired(); }
      catch (error) { await this.rows.update(row.id, { status: 'pending' }); throw error; }
      // A concurrent sql.js transaction may have rolled back our claim before the flush.
      if (!await this.rows.existsBy({ id: row.id, status: 'unconfirmed' })) continue;
      const result = await this.management.runJavaCommandOnce(serverId, row.command, rconPort, rconPassword);
      if (!result.success) continue;
      const output = result.output.trim();
      const given = /^Gave (\d+) \[.+\] to ([A-Za-z0-9_]{1,16})$/i.exec(output);
      if (given && Number(given[1]) === row.count && given[2].toLowerCase() === row.player.toLowerCase()) {
        await this.rows.update(row.id, { status: 'delivered' });
      } else if (/^No player was found[.!]?$/i.test(output)) {
        await this.rows.update(row.id, { status: 'pending' });
      }
    }
  }
}
