jest.mock('src/common/docker/docker-api', () => ({ docker: { events: jest.fn() } }));

import { docker } from 'src/common/docker/docker-api';
import { ServerStatusEventsService, StatusChange } from './server-status-events.service';

const mockEvents = docker.events as jest.Mock;

const event = (Action: string, Attributes: Record<string, string> = { 'com.docker.compose.project': 'srv', 'com.docker.compose.service': 'mc' }) => ({ Action, Actor: { ID: 'c1', Attributes } });

describe('ServerStatusEventsService', () => {
  let management: { getAllServersStatus: jest.Mock; getServerStatus: jest.Mock; findServerForContainer: jest.Mock; forgetContainer: jest.Mock };
  let service: ServerStatusEventsService;
  let streams: Array<{ emit: (e: ReturnType<typeof event>) => void; end: () => void; fail: (error: Error) => void; signal: AbortSignal }>;

  const flush = async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };

  beforeEach(() => {
    jest.useFakeTimers();
    streams = [];
    mockEvents.mockReset().mockImplementation(
      (onEvent, signal: AbortSignal) =>
        new Promise<void>((resolve, reject) => {
          streams.push({ emit: onEvent, end: resolve, fail: reject, signal });
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    management = {
      getAllServersStatus: jest.fn().mockResolvedValue({ srv: 'stopped', other: 'running' }),
      getServerStatus: jest.fn().mockResolvedValue('running'),
      findServerForContainer: jest.fn().mockResolvedValue('srv'),
      forgetContainer: jest.fn(),
    };
    service = new ServerStatusEventsService(management as any);
  });

  afterEach(() => {
    service.onModuleDestroy();
    jest.useRealTimers();
  });

  it('opens one Docker stream for all listeners and closes it with the last one', async () => {
    const a = service.changes().subscribe();
    const b = service.changes().subscribe();
    await flush();
    expect(mockEvents).toHaveBeenCalledTimes(1);

    a.unsubscribe();
    expect(streams[0].signal.aborted).toBe(false);
    b.unsubscribe();
    expect(streams[0].signal.aborted).toBe(true);
  });

  it('announces changes once events settle, and only real changes', async () => {
    const seen: StatusChange[] = [];
    const subscription = service.changes().subscribe((change) => seen.push(change));
    await flush();
    // The first resync announces every server, in case one changed after a client's snapshot.
    expect(seen).toEqual([
      { serverId: 'srv', status: 'stopped' },
      { serverId: 'other', status: 'running' },
    ]);
    seen.length = 0;

    streams[0].emit(event('die'));
    streams[0].emit(event('destroy'));
    streams[0].emit(event('create'));
    streams[0].emit(event('start'));
    await flush();
    jest.advanceTimersByTime(100);
    await flush();

    expect(management.getServerStatus).toHaveBeenCalledTimes(1);
    expect(management.forgetContainer).toHaveBeenCalledWith('srv');
    expect(seen).toEqual([{ serverId: 'srv', status: 'running' }]);

    streams[0].emit(event('restart'));
    await flush();
    jest.advanceTimersByTime(100);
    await flush();
    expect(seen).toHaveLength(1);
    subscription.unsubscribe();
  });

  it('ignores containers that are not servers and survives lookup failures', async () => {
    const seen: StatusChange[] = [];
    const subscription = service.changes().subscribe((change) => seen.push(change));
    await flush();
    seen.length = 0;

    management.findServerForContainer.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('io'));
    streams[0].emit(event('start', { name: 'postgres' }));
    streams[0].emit(event('start'));
    await flush();
    jest.advanceTimersByTime(100);
    await flush();

    expect(management.getServerStatus).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
    subscription.unsubscribe();
  });

  it('reconnects with backoff and announces what changed while disconnected', async () => {
    const seen: StatusChange[] = [];
    const subscription = service.changes().subscribe((change) => seen.push(change));
    await flush();
    seen.length = 0;

    management.getAllServersStatus.mockResolvedValue({ srv: 'running', other: 'running' });
    streams[0].fail(new Error('daemon restarted'));
    await flush();
    expect(mockEvents).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1_000);
    await flush();
    expect(mockEvents).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([{ serverId: 'srv', status: 'running' }]);

    // A clean end is retried too, with a longer wait.
    streams[1].end();
    await flush();
    jest.advanceTimersByTime(1_000);
    await flush();
    expect(mockEvents).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(1_000);
    await flush();
    expect(mockEvents).toHaveBeenCalledTimes(3);

    // A connection that stayed up resets the backoff.
    jest.advanceTimersByTime(61_000);
    streams[2].end();
    await flush();
    jest.advanceTimersByTime(1_000);
    await flush();
    expect(mockEvents).toHaveBeenCalledTimes(4);
    subscription.unsubscribe();
  });

  it('drops pending reads when the last listener leaves', async () => {
    const subscription = service.changes().subscribe();
    await flush();
    streams[0].emit(event('start'));
    await flush();
    subscription.unsubscribe();
    jest.advanceTimersByTime(100);
    await flush();
    expect(management.getServerStatus).not.toHaveBeenCalled();
  });
});
