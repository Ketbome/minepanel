import { NotificationsService } from 'src/notifications/notifications.service';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { announcementCommand, announcementLines, ScheduledTasksService } from './scheduled-tasks.service';
import { ScheduledTask } from './entities/scheduled-task.entity';
import { ServerManagementService } from 'src/server-management/server-management.service';
import { DockerComposeService } from 'src/docker-compose/docker-compose.service';

describe('ScheduledTasksService', () => {
  let notifications: { getAlertRules: jest.Mock; sendOperationalAlert: jest.Mock };
  let service: ScheduledTasksService;
  let taskRepo: { create: jest.Mock; save: jest.Mock; findOne: jest.Mock; find: jest.Mock; remove: jest.Mock };
  let serverManagement: { restartServer: jest.Mock; executeCommand: jest.Mock; getServerStatus: jest.Mock };
  let dockerCompose: { getServerConfig: jest.Mock };

  beforeEach(async () => {
    notifications = { getAlertRules: jest.fn().mockResolvedValue({ enabled: true, taskFailureEnabled: false }), sendOperationalAlert: jest.fn().mockResolvedValue(undefined) };
    taskRepo = {
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => x),
      findOne: jest.fn(),
      find: jest.fn(),
      remove: jest.fn(),
    };
    serverManagement = { restartServer: jest.fn(), executeCommand: jest.fn(), getServerStatus: jest.fn() };
    dockerCompose = { getServerConfig: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ScheduledTasksService,
        { provide: NotificationsService, useValue: notifications },
        { provide: getRepositoryToken(ScheduledTask), useValue: taskRepo },
        { provide: ServerManagementService, useValue: serverManagement },
        { provide: DockerComposeService, useValue: dockerCompose },
      ],
    }).compile();

    service = module.get<ScheduledTasksService>(ScheduledTasksService);
  });

  describe('create', () => {
    it('should reject a command task without a command', async () => {
      await expect(
        service.create('srv', { name: 't', type: 'command', intervalMinutes: 5 } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should null the command and schedule the next run for a restart task', async () => {
      const before = Date.now();

      const task = await service.create('srv', { name: 'restart', type: 'restart', intervalMinutes: 10 } as any);

      expect(task.command).toBeNull();
      expect(task.nextRunAt.getTime()).toBeGreaterThanOrEqual(before + 10 * 60 * 1000);
    });

    it('should keep the command for a command task', async () => {
      const task = await service.create('srv', {
        name: 'say-hi',
        type: 'command',
        command: 'say hi',
        intervalMinutes: 15,
      } as any);

      expect(task.command).toBe('say hi');
    });
  });

  describe('console permission', () => {
    it('keeps command tasks away from users without useConsole', async () => {
      await expect(service.create('srv', { name: 'x', type: 'command', command: 'op me', intervalMinutes: 5 } as any, false)).rejects.toThrow(ForbiddenException);
      expect(await service.create('srv', { name: 'r', type: 'restart', intervalMinutes: 5 } as any, false)).toMatchObject({ type: 'restart' });

      taskRepo.findOne.mockResolvedValue({ id: 1, serverId: 'srv', type: 'command', command: 'say hi', enabled: false });
      await expect(service.update('srv', 1, { enabled: true }, false)).rejects.toThrow(ForbiddenException);
      await expect(service.runNow('srv', 1, false)).rejects.toThrow(ForbiddenException);
      expect(serverManagement.executeCommand).not.toHaveBeenCalled();

      taskRepo.findOne.mockResolvedValue({ id: 2, serverId: 'srv', type: 'restart', command: null });
      await expect(service.update('srv', 2, { type: 'command', command: 'op me' } as any, false)).rejects.toThrow(ForbiddenException);
    });
  });

  describe('create with cron schedule', () => {
    it('should compute nextRunAt from the cron expression', async () => {
      const task = await service.create('srv', { name: 'nightly', type: 'restart', scheduleKind: 'cron', cronExpression: '0 4 * * *' } as any);

      expect(task.scheduleKind).toBe('cron');
      expect(task.intervalMinutes).toBeNull();
      expect(task.cronExpression).toBe('0 4 * * *');
      expect(task.nextRunAt.getHours()).toBe(4);
      expect(task.nextRunAt.getMinutes()).toBe(0);
      expect(task.nextRunAt.getTime()).toBeGreaterThan(Date.now());
    });

    it('should reject an invalid cron expression', async () => {
      await expect(service.create('srv', { name: 'bad', type: 'restart', scheduleKind: 'cron', cronExpression: 'not a cron' } as any)).rejects.toThrow(BadRequestException);
    });

    it('should reject a cron task without an expression', async () => {
      await expect(service.create('srv', { name: 'bad', type: 'restart', scheduleKind: 'cron' } as any)).rejects.toThrow(BadRequestException);
    });

    it('should reject an interval task without intervalMinutes', async () => {
      await expect(service.create('srv', { name: 'bad', type: 'restart' } as any)).rejects.toThrow(BadRequestException);
    });
  });

  describe('update schedule kind', () => {
    it('should switch an interval task to cron and recompute nextRunAt', async () => {
      taskRepo.findOne.mockResolvedValue({
        id: 1,
        serverId: 'srv',
        type: 'restart',
        command: null,
        scheduleKind: 'interval',
        intervalMinutes: 10,
        cronExpression: null,
        enabled: true,
        nextRunAt: new Date(0),
      });

      const task = await service.update('srv', 1, { scheduleKind: 'cron', cronExpression: '*/5 * * * *' } as any);

      expect(task.scheduleKind).toBe('cron');
      expect(task.intervalMinutes).toBeNull();
      expect(task.cronExpression).toBe('*/5 * * * *');
      expect(task.nextRunAt.getTime()).toBeGreaterThan(Date.now());
      expect(task.nextRunAt.getTime()).toBeLessThanOrEqual(Date.now() + 5 * 60 * 1000);
    });
  });

  describe('getOwnedTask (via remove)', () => {
    it('should throw NotFoundException when the task belongs to another server', async () => {
      taskRepo.findOne.mockResolvedValue({ id: 1, serverId: 'other' });

      await expect(service.remove('srv', 1)).rejects.toThrow(NotFoundException);
    });

    it('should throw NotFoundException when the task does not exist', async () => {
      taskRepo.findOne.mockResolvedValue(null);

      await expect(service.remove('srv', 99)).rejects.toThrow(NotFoundException);
    });
  });

  describe('update', () => {
    it('should recompute nextRunAt when the interval changes', async () => {
      taskRepo.findOne.mockResolvedValue({
        id: 1,
        serverId: 'srv',
        type: 'restart',
        command: null,
        intervalMinutes: 10,
        enabled: true,
        nextRunAt: new Date(0),
      });
      const before = Date.now();

      const task = await service.update('srv', 1, { intervalMinutes: 30 } as any);

      expect(task.intervalMinutes).toBe(30);
      expect(task.nextRunAt.getTime()).toBeGreaterThanOrEqual(before + 30 * 60 * 1000);
    });

    it('should reject changing a task to command type without a command', async () => {
      taskRepo.findOne.mockResolvedValue({
        id: 1,
        serverId: 'srv',
        type: 'restart',
        command: null,
        intervalMinutes: 10,
        enabled: true,
        nextRunAt: new Date(),
      });

      await expect(service.update('srv', 1, { type: 'command' } as any)).rejects.toThrow(BadRequestException);
    });
  });

  describe('runNow', () => {
    it('should skip a command task when RCON port is not configured', async () => {
      taskRepo.findOne.mockResolvedValue({
        id: 1,
        serverId: 'srv',
        type: 'command',
        command: 'say hi',
        intervalMinutes: 10,
        enabled: true,
        nextRunAt: new Date(),
      });
      dockerCompose.getServerConfig.mockResolvedValue({ rconPort: '' });

      const task = await service.runNow('srv', 1);

      expect(task.lastResult).toContain('RCON port not configured');
      expect(serverManagement.executeCommand).not.toHaveBeenCalled();
    });

    it('should restart the server for a restart task', async () => {
      taskRepo.findOne.mockResolvedValue({
        id: 1,
        serverId: 'srv',
        type: 'restart',
        command: null,
        intervalMinutes: 10,
        enabled: true,
        nextRunAt: new Date(),
      });
      serverManagement.restartServer.mockResolvedValue(true);

      const task = await service.runNow('srv', 1);

      expect(serverManagement.restartServer).toHaveBeenCalledWith('srv');
      expect(task.lastResult).toBe('Server restarted');
    });
  });
  describe('remaining behaviour', () => {
    const baseTask = () => ({ id: 1, serverId: 'srv', name: 't', type: 'command', command: 'say hi', scheduleKind: 'interval', intervalMinutes: 10, cronExpression: null, enabled: true, nextRunAt: new Date(), lastRunAt: null, lastResult: null });

    it('lists tasks per server', async () => {
      taskRepo.find.mockResolvedValue(['task']);
      expect(await service.listByServer('srv')).toEqual(['task']);
      expect(taskRepo.find).toHaveBeenCalledWith({ where: { serverId: 'srv' }, order: { createdAt: 'ASC' } });
    });

    it('update changes name, command, type and re-enables with a fresh nextRunAt', async () => {
      const task: any = { ...baseTask(), enabled: false, nextRunAt: new Date(0) };
      taskRepo.findOne.mockResolvedValue(task);

      const updated = await service.update('srv', 1, { name: 'renamed', command: 'stop', enabled: true });
      expect(updated).toMatchObject({ name: 'renamed', command: 'stop', enabled: true });
      expect(updated.nextRunAt.getTime()).toBeGreaterThan(Date.now());

      await service.update('srv', 1, { type: 'restart' });
      expect(task.command).toBeNull();

      await service.update('srv', 1, { enabled: false });
      expect(task.enabled).toBe(false);
    });

    it('update keeps the schedule when nothing schedule-related changed', async () => {
      const task: any = { ...baseTask(), nextRunAt: new Date(123) };
      taskRepo.findOne.mockResolvedValue(task);
      await service.update('srv', 1, { scheduleKind: 'interval', intervalMinutes: 10 });
      expect(task.nextRunAt.getTime()).toBe(123);
    });

    it('remove deletes an owned task', async () => {
      const task = baseTask();
      taskRepo.findOne.mockResolvedValue(task);
      await service.remove('srv', 1);
      expect(taskRepo.remove).toHaveBeenCalledWith(task);
    });

    it('runNow executes restart and command tasks and records the result', async () => {
      const restart: any = { ...baseTask(), type: 'restart', command: null };
      taskRepo.findOne.mockResolvedValue(restart);
      serverManagement.restartServer.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      expect((await service.runNow('srv', 1)).lastResult).toBe('Server restarted');
      expect((await service.runNow('srv', 1)).lastResult).toBe('Failed to restart server');
      expect(restart.lastRunAt).toBeInstanceOf(Date);

      const command: any = baseTask();
      taskRepo.findOne.mockResolvedValue(command);
      dockerCompose.getServerConfig.mockResolvedValue({ rconPort: '25575', rconPassword: 'pw' });
      serverManagement.executeCommand.mockResolvedValueOnce({ success: true, output: 'done' }).mockResolvedValueOnce({ success: true, output: '' }).mockResolvedValueOnce({ success: false, output: 'nope' });
      expect((await service.runNow('srv', 1)).lastResult).toBe('done');
      expect((await service.runNow('srv', 1)).lastResult).toBe('Command executed');
      expect((await service.runNow('srv', 1)).lastResult).toBe('Command failed: nope');
      expect(serverManagement.executeCommand).toHaveBeenCalledWith('srv', 'say hi', '25575', 'pw');

      const empty: any = { ...baseTask(), command: null };
      taskRepo.findOne.mockResolvedValue(empty);
      expect((await service.runNow('srv', 1)).lastResult).toBe('No command configured');

      taskRepo.findOne.mockResolvedValue(command);
      serverManagement.executeCommand.mockRejectedValueOnce(new Error('rcon down'));
      expect((await service.runNow('srv', 1)).lastResult).toBe('Execution failed: rcon down');
    });

    it('runs due tasks on the timer, skipping overlapping runs and surviving errors', async () => {
      jest.useFakeTimers();
      try {
        const due: any = { ...baseTask(), type: 'restart' };
        taskRepo.find.mockResolvedValueOnce([due]).mockRejectedValueOnce(new Error('db'));
        serverManagement.restartServer.mockResolvedValue(true);

        service.onModuleInit();
        await jest.advanceTimersByTimeAsync(30_000);
        expect(serverManagement.restartServer).toHaveBeenCalledWith('srv');
        expect(taskRepo.save).toHaveBeenCalledWith(expect.objectContaining({ lastResult: 'Server restarted' }));

        await jest.advanceTimersByTimeAsync(30_000);
        expect(taskRepo.find).toHaveBeenCalledTimes(2);

        (service as any).running = true;
        await jest.advanceTimersByTimeAsync(30_000);
        expect(taskRepo.find).toHaveBeenCalledTimes(2);
        (service as any).running = false;

        service.onModuleDestroy();
        service.onModuleDestroy();
        await jest.advanceTimersByTimeAsync(30_000);
        expect(taskRepo.find).toHaveBeenCalledTimes(2);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('announcements', () => {
    const owned = (overrides: Partial<ScheduledTask> = {}) =>
      ({ id: 7, serverId: 'srv', type: 'announce', command: 'Join our Discord\n\n  &aVote daily  \nRead /rules', announcementIndex: 0, scheduleKind: 'interval', intervalMinutes: 10, ...overrides }) as ScheduledTask;

    it('builds a tellraw command that keeps quotes and braces inside the JSON text', () => {
      expect(announcementLines(' a \n\n b ')).toEqual(['a', 'b']);
      expect(announcementLines(null)).toEqual([]);
      expect(announcementCommand('&aHi "you" }{ &Lbold &zkeep')).toBe('tellraw @a {"text":"§aHi \\"you\\" }{ §Lbold &zkeep"}');
    });

    it('validates the message list on create and update', async () => {
      await expect(service.create('srv', { name: 'a', type: 'announce', command: ' \n ', intervalMinutes: 5 } as any)).rejects.toThrow('At least one message');
      await expect(service.create('srv', { name: 'a', type: 'announce', command: Array(21).fill('m').join('\n'), intervalMinutes: 5 } as any)).rejects.toThrow('At most 20');
      await expect(service.create('srv', { name: 'a', type: 'announce', command: 'x'.repeat(257), intervalMinutes: 5 } as any)).rejects.toThrow('at most 256');
      const task = await service.create('srv', { name: 'a', type: 'announce', command: 'hello', intervalMinutes: 5 } as any);
      expect(task.command).toBe('hello');
    });

    it('sends the messages in order, wraps around, and does not skip one the server missed', async () => {
      const task = owned();
      taskRepo.findOne.mockResolvedValue(task);
      dockerCompose.getServerConfig.mockResolvedValue({ rconPort: '25575', rconPassword: 'pw' });
      serverManagement.executeCommand.mockResolvedValue({ success: true, output: '' });

      await service.runNow('srv', 7);
      expect(serverManagement.executeCommand).toHaveBeenLastCalledWith('srv', 'tellraw @a {"text":"Join our Discord"}', '25575', 'pw');
      expect(task.lastResult).toBe('Announced 1/3: Join our Discord');
      await service.runNow('srv', 7);
      expect(serverManagement.executeCommand).toHaveBeenLastCalledWith('srv', 'tellraw @a {"text":"§aVote daily"}', '25575', 'pw');
      await service.runNow('srv', 7);
      await service.runNow('srv', 7);
      expect(task.lastResult).toBe('Announced 1/3: Join our Discord');

      serverManagement.executeCommand.mockResolvedValueOnce({ success: false, output: 'Container not found or not running' });
      await service.runNow('srv', 7);
      expect(task.lastResult).toBe('Command failed: Container not found or not running');
      expect(task.announcementIndex).toBe(1);
    });

    it('keeps the 1024 limit for command tasks only', async () => {
      await expect(service.create('srv', { name: 'c', type: 'command', command: 'say ' + 'x'.repeat(1021), intervalMinutes: 5 } as any)).rejects.toThrow('at most 1024');
      const long = Array(20).fill('m'.repeat(200)).join('\n');
      expect((await service.create('srv', { name: 'a', type: 'announce', command: long, intervalMinutes: 5 } as any)).command).toBe(long);
    });

    it('sends literal Bedrock rawtext, preserves rotation while stopped, and resumes with the next line', async () => {
      const task = owned({ command: '§aHello "there"\nSecond message' });
      taskRepo.findOne.mockResolvedValue(task);
      dockerCompose.getServerConfig.mockResolvedValue({ edition: 'BEDROCK' });
      serverManagement.getServerStatus.mockResolvedValue('running');
      serverManagement.executeCommand.mockResolvedValue({ success: true, delivery: 'sent' });

      await service.runNow('srv', 7, false);
      expect(task.lastResult).toBe('Sent announcement 1/2: §aHello "there"');
      const [id, command] = serverManagement.executeCommand.mock.calls[0];
      expect(id).toBe('srv');
      expect(JSON.parse(command.slice('tellraw @a '.length))).toEqual({ rawtext: [{ text: '§aHello "there"' }] });
      expect(task.announcementIndex).toBe(1);

      serverManagement.getServerStatus.mockResolvedValueOnce('stopped');
      await service.runNow('srv', 7);
      expect(task.lastResult).toBe('Command skipped: server is stopped');
      expect(serverManagement.executeCommand).toHaveBeenCalledTimes(1);
      expect(task.announcementIndex).toBe(1);

      await service.runNow('srv', 7);
      expect(task.lastResult).toBe('Sent announcement 2/2: Second message');
      expect(serverManagement.executeCommand).toHaveBeenLastCalledWith('srv', 'tellraw @a {"rawtext":[{"text":"Second message"}]}');
      expect(task.announcementIndex).toBe(0);
    });

    it('distinguishes Bedrock delivery, unconfirmed delivery, failed dispatch, and an unavailable server', async () => {
      const task = owned({ type: 'command', command: 'list' });
      taskRepo.findOne.mockResolvedValue(task);
      dockerCompose.getServerConfig.mockResolvedValue({ edition: 'BEDROCK' });
      serverManagement.getServerStatus.mockResolvedValue('running');
      serverManagement.executeCommand.mockResolvedValueOnce({ success: true, delivery: 'sent' });
      await service.runNow('srv', 7);
      expect(serverManagement.executeCommand).toHaveBeenLastCalledWith('srv', 'list');
      expect(task.lastResult).toBe('Command sent to the Bedrock console');

      const announce = owned({ announcementIndex: 1 });
      taskRepo.findOne.mockResolvedValue(announce);
      for (const [response, expected] of [
        [{ success: true }, 'Command delivery unconfirmed'],
        [{ success: false, output: 'helper exited' }, 'Command failed: helper exited'],
      ] as const) {
        serverManagement.executeCommand.mockResolvedValueOnce(response);
        await service.runNow('srv', 7);
        expect(announce.lastResult).toBe(expected);
        expect(announce.announcementIndex).toBe(1);
      }
      serverManagement.getServerStatus.mockResolvedValueOnce('not_found');
      await service.runNow('srv', 7);
      expect(announce.lastResult).toBe('Command failed: server status unavailable');
      expect(announce.announcementIndex).toBe(1);
      expect(serverManagement.executeCommand).toHaveBeenCalledTimes(3);
    });

    it('never runs the same task twice at once', async () => {
      const task = owned();
      taskRepo.findOne.mockResolvedValue(task);
      dockerCompose.getServerConfig.mockResolvedValue({ rconPort: '25575' });
      let release!: () => void;
      serverManagement.executeCommand.mockReturnValueOnce(new Promise((resolve) => (release = () => resolve({ success: true, output: '' }))));

      const first = service.runNow('srv', 7);
      await new Promise((resolve) => setImmediate(resolve));
      await expect(service.runNow('srv', 7)).rejects.toThrow(ConflictException);
      release();
      await first;

      expect(serverManagement.executeCommand).toHaveBeenCalledTimes(1);
      expect(task.announcementIndex).toBe(1);
      // Once finished, the task can run again.
      serverManagement.executeCommand.mockResolvedValueOnce({ success: true, output: '' });
      await service.runNow('srv', 7);
      expect(task.announcementIndex).toBe(2);
    });

    it('reports an empty list and resets the rotation when the messages change', async () => {
      const empty = owned({ command: '' });
      taskRepo.findOne.mockResolvedValueOnce(empty);
      await service.runNow('srv', 7);
      expect(empty.lastResult).toBe('No messages configured');

      const task = owned({ announcementIndex: 2 });
      taskRepo.findOne.mockResolvedValueOnce(task);
      await service.update('srv', 7, { command: 'new one' } as any);
      expect(task.announcementIndex).toBe(0);

      // Switching type with the same text also starts over.
      const retyped = owned({ type: 'command', command: 'say hi', announcementIndex: 3 });
      taskRepo.findOne.mockResolvedValueOnce(retyped);
      await service.update('srv', 7, { type: 'announce' } as any);
      expect(retyped.announcementIndex).toBe(0);
    });
  });
  it('sends one sanitized task failure, mutes duplicate restart errors and honors cooldown', async () => {
    notifications.getAlertRules.mockResolvedValue({ enabled: true, taskFailureEnabled: true, cooldownMinutes: 60 });
    taskRepo.findOne.mockResolvedValue({ id: 12, serverId: 'srv', type: 'restart', intervalMinutes: 5 });
    serverManagement.restartServer.mockResolvedValue(false);
    await service.runNow('srv', 12);await service.runNow('srv', 12);
    expect(serverManagement.restartServer).toHaveBeenCalledWith('srv', false);
    expect(notifications.sendOperationalAlert).toHaveBeenCalledTimes(1);
    expect(notifications.sendOperationalAlert).toHaveBeenCalledWith('task', 'srv', 'Task #12 (restart) failed');
  });

  it('does not mistake skipped commands or successful command output for a task failure', async () => {
    notifications.getAlertRules.mockResolvedValue({ enabled: true, taskFailureEnabled: true, cooldownMinutes: 60 });
    taskRepo.findOne.mockResolvedValue({ id: 2, serverId: 'srv', type: 'command', command: 'say hello', intervalMinutes: 5 });
    dockerCompose.getServerConfig.mockResolvedValue({});await service.runNow('srv', 2);
    dockerCompose.getServerConfig.mockResolvedValue({ rconPort: '25575' });
    serverManagement.executeCommand.mockResolvedValue({ success: true, output: 'Command failed: text printed by command' });
    await service.runNow('srv', 2);expect(notifications.sendOperationalAlert).not.toHaveBeenCalled();
    serverManagement.executeCommand.mockResolvedValue({ success: false, output: 'private token' });
    await service.runNow('srv', 2);expect(notifications.sendOperationalAlert).toHaveBeenCalledWith('task', 'srv', 'Task #2 (command) failed');
  });
});
