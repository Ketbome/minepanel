import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { bytesSize, demux, docker, endpoint, formatStats, toUnixTimestamp } from './docker-api';

const frame = (type: number, text: string) => {
  const header = Buffer.alloc(8);
  header[0] = type;
  header.writeUInt32BE(Buffer.byteLength(text), 4);
  return Buffer.concat([header, Buffer.from(text)]);
};

const START = Date.parse('2026-12-18T10:00:00Z');
const readTime = (seconds: number) => new Date(START + seconds * 1000).toISOString();

// CPU time and read time are in seconds. Without `pre` the daemon sends Go's zero time, as
// Podman does on every first read and Docker does on one-shot reads.
const rawStats = (cpu: number, read: number, pre?: { cpu: number; read: number }) => ({
  read: readTime(read),
  preread: pre ? readTime(pre.read) : '0001-01-01T00:00:00Z',
  cpu_stats: { cpu_usage: { total_usage: cpu * 1e9 } },
  precpu_stats: { cpu_usage: { total_usage: (pre?.cpu ?? 0) * 1e9 } },
  memory_stats: { usage: 600 * 1024 * 1024, limit: 2 * 1024 ** 3, stats: { inactive_file: 88 * 1024 * 1024 } },
});

describe('docker-api', () => {
  describe('endpoint', () => {
    it('follows DOCKER_HOST like the CLI and falls back to the default socket', () => {
      expect(endpoint({ DOCKER_HOST: 'unix:///run/user/1000/docker.sock' })).toEqual({ socketPath: '/run/user/1000/docker.sock' });
      expect(endpoint({ DOCKER_HOST: 'tcp://socket-proxy:2375' })).toEqual({ host: 'socket-proxy', port: 2375 });
      expect(endpoint({ DOCKER_HOST: 'tcp://10.0.0.1' })).toEqual({ host: '10.0.0.1', port: 2375 });
      expect(endpoint({})).toEqual({ socketPath: '/var/run/docker.sock' });
    });
  });

  describe('demux', () => {
    it('splits multiplexed frames into stdout and stderr', () => {
      expect(demux(Buffer.concat([frame(1, 'a\n'), frame(2, 'b\n'), frame(1, 'c\n')]))).toEqual({ stdout: 'a\nc\n', stderr: 'b\n' });
    });

    it('returns raw TTY output as stdout', () => {
      expect(demux(Buffer.from('2026-12-18T10:00:00Z hello\r\n'))).toEqual({ stdout: '2026-12-18T10:00:00Z hello\r\n', stderr: '' });
      expect(demux(Buffer.from('hi'))).toEqual({ stdout: 'hi', stderr: '' });
    });
  });

  describe('toUnixTimestamp', () => {
    const now = Date.parse('2026-12-18T10:00:00.000Z');

    it('passes Unix timestamps through', () => {
      expect(toUnixTimestamp('1766052000.5')).toBe('1766052000.5');
    });

    it('turns Go durations into a time before now', () => {
      expect(toUnixTimestamp('10m', now)).toBe(`${now / 1000 - 600}.000000000`);
      expect(toUnixTimestamp('1h30m', now)).toBe(`${now / 1000 - 5400}.000000000`);
      expect(toUnixTimestamp('1500ms', now)).toBe(`${now / 1000 - 2}.500000000`);
    });

    it('keeps the nanoseconds of RFC 3339 times', () => {
      expect(toUnixTimestamp('2026-12-18T10:00:00.123456789Z')).toBe(`${now / 1000}.123456789`);
      expect(toUnixTimestamp('2026-12-18T12:00:00.5+02:00')).toBe(`${now / 1000}.500000000`);
      expect(toUnixTimestamp('2026-12-18T10:00:00Z')).toBe(`${now / 1000}.000000000`);
    });

    it('rejects anything else', () => {
      expect(() => toUnixTimestamp('yesterday')).toThrow('Invalid timestamp');
    });
  });

  describe('formatting', () => {
    it('prints sizes like docker stats', () => {
      expect(bytesSize(0)).toBe('0B');
      expect(bytesSize(512 * 1024 * 1024)).toBe('512MiB');
      expect(bytesSize(1.5 * 1024 ** 3)).toBe('1.5GiB');
      expect(bytesSize(1234567)).toBe('1.177MiB');
    });

    it('computes CPU time over wall time, where 100% is one core', () => {
      const previous = { cpu: 10e9, readAt: START };
      expect(formatStats(rawStats(11, 1), previous)).toEqual({ cpuUsage: '100.00%', memoryUsage: '512MiB', memoryLimit: '2GiB' });
      expect(formatStats(rawStats(10.5, 10), previous).cpuUsage).toBe('5.00%');
      expect(formatStats(rawStats(16, 2), previous).cpuUsage).toBe('300.00%');
    });

    it('ignores system_cpu_usage, which excludes idle time on Podman', () => {
      const raw = rawStats(10.2, 1);
      const podman = { ...raw, cpu_stats: { ...raw.cpu_stats, system_cpu_usage: 0.21e9, online_cpus: 8 } };
      expect(formatStats(podman, { cpu: 10e9, readAt: START }).cpuUsage).toBe('20.00%');
    });

    it('reports zero CPU without an earlier sample, when nothing moved or after a restart', () => {
      expect(formatStats(rawStats(10, 1)).cpuUsage).toBe('0.00%');
      expect(formatStats(rawStats(10, 1), { cpu: 10e9, readAt: START }).cpuUsage).toBe('0.00%');
      expect(formatStats(rawStats(11, 0), { cpu: 10e9, readAt: START }).cpuUsage).toBe('0.00%');
      expect(formatStats(rawStats(1, 1), { cpu: 10e9, readAt: START }).cpuUsage).toBe('0.00%');
    });

    it('subtracts the page cache on cgroup v1 and v2 and copes with missing memory stats', () => {
      const raw = rawStats(10, 1);
      expect(formatStats({ ...raw, memory_stats: { usage: 100, limit: 1000, stats: { total_inactive_file: 40 } } })).toMatchObject({ memoryUsage: '60B', memoryLimit: '1000B' });
      expect(formatStats({ ...raw, memory_stats: {} }).memoryUsage).toBe('0B');
    });
  });

  describe('against a fake daemon', () => {
    let server: http.Server;
    let dir: string;
    let handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void;
    const calls: string[] = [];
    const previousHost = process.env.DOCKER_HOST;

    beforeAll(async () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docker-api-'));
      const socket = path.join(dir, 'docker.sock');
      server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          calls.push(`${req.method} ${req.url}${body ? ` ${body}` : ''}`);
          handler(req, body, res);
        });
      });
      await new Promise<void>((resolve) => server.listen(socket, resolve));
      process.env.DOCKER_HOST = `unix://${socket}`;
    });

    afterAll(async () => {
      process.env.DOCKER_HOST = previousHost;
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(dir, { recursive: true, force: true });
    });

    beforeEach(() => {
      calls.length = 0;
    });

    const reply = (res: http.ServerResponse, status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };

    it('inspects a container and surfaces daemon errors', async () => {
      handler = (req, _body, res) => (req.url!.includes('gone') ? reply(res, 404, { message: 'No such container: gone' }) : reply(res, 200, { Id: 'abc', State: { Status: 'running' } }));
      await expect(docker.inspect('abc')).resolves.toMatchObject({ State: { Status: 'running' } });
      await expect(docker.inspect('gone')).rejects.toThrow('No such container: gone');
      expect(calls[0]).toBe('GET /containers/abc/json');
    });

    it('reports the status when the error body is not JSON or empty', async () => {
      handler = (req, _body, res) => (req.url!.includes('text') ? reply(res, 500, 'boom') : reply(res, 500, ''));
      await expect(docker.inspect('text')).rejects.toThrow('boom');
      await expect(docker.inspect('empty')).rejects.toThrow('Docker API GET /containers/empty/json failed with 500');
    });

    it('lists container ids by name filter', async () => {
      handler = (_req, _body, res) => reply(res, 200, [{ Id: 'one' }, { Id: 'two' }]);
      await expect(docker.findContainerIds('^/srv$')).resolves.toEqual(['one', 'two']);
      expect(decodeURIComponent(calls[0])).toBe('GET /containers/json?all=1&filters={"name":["^/srv$"]}');
    });

    it('lists every container, with or without filters', async () => {
      const container = { Id: 'one', Names: ['/srv'], State: 'exited', Labels: {} };
      handler = (_req, _body, res) => reply(res, 200, [container]);
      await expect(docker.listContainers()).resolves.toEqual([container]);
      await docker.listContainers({ status: ['running'] });
      expect(calls[0]).toBe('GET /containers/json?all=1');
      expect(decodeURIComponent(calls[1])).toBe('GET /containers/json?all=1&filters={"status":["running"]}');
    });

    it('samples stats once with the daemon pre-sample, then one-shot against the previous one', async () => {
      const now = jest.spyOn(Date, 'now');
      const samples = [rawStats(11, 1, { cpu: 10, read: 0 }), rawStats(12.5, 16)];
      handler = (_req, _body, res) => reply(res, 200, samples.shift());

      now.mockReturnValue(1_000_000);
      await expect(docker.stats('c1')).resolves.toMatchObject({ cpuUsage: '100.00%' });
      now.mockReturnValue(1_001_000);
      await expect(docker.stats('c1')).resolves.toMatchObject({ cpuUsage: '100.00%' });
      now.mockReturnValue(1_015_000);
      await expect(docker.stats('c1')).resolves.toMatchObject({ cpuUsage: '10.00%' });
      expect(calls).toEqual(['GET /containers/c1/stats?stream=false', 'GET /containers/c1/stats?stream=false&one-shot=true']);

      // A sample older than ten minutes is dropped, so the next read waits for a fresh pair.
      samples.push(rawStats(20, 1001, { cpu: 19, read: 1000 }));
      now.mockReturnValue(2_000_000);
      await docker.stats('c1');
      expect(calls[2]).toBe('GET /containers/c1/stats?stream=false');
      now.mockRestore();
    });

    it('takes the earlier sample itself when the daemon sends none (Podman)', async () => {
      const samples = [rawStats(10, 0), rawStats(10.25, 1)];
      handler = (_req, _body, res) => reply(res, 200, samples.shift());
      await expect(docker.stats('podman1')).resolves.toMatchObject({ cpuUsage: '25.00%' });
      expect(calls).toEqual(['GET /containers/podman1/stats?stream=false', 'GET /containers/podman1/stats?stream=false&one-shot=true']);
    });

    it('reads logs with the CLI options translated', async () => {
      handler = (_req, _body, res) => {
        res.writeHead(200);
        res.end(Buffer.concat([frame(1, 'out\n'), frame(2, 'err\n')]));
      };
      await expect(docker.logs('c1', { tail: 10, since: '1766052000', until: '1766052100' })).resolves.toEqual({ stdout: 'out\n', stderr: 'err\n' });
      expect(calls[0]).toBe('GET /containers/c1/logs?stdout=1&stderr=1&timestamps=1&tail=10&since=1766052000&until=1766052100');
    });

    it('runs exec and waits for the exit code', async () => {
      let inspections = 0;
      handler = (req, _body, res) => {
        if (req.url === '/containers/c1/exec') return reply(res, 201, { Id: 'e1' });
        if (req.url === '/exec/e1/start') {
          res.writeHead(200, { 'Content-Type': 'application/vnd.docker.multiplexed-stream' });
          return res.end(Buffer.concat([frame(1, 'There are 0 players online\n'), frame(2, 'warn\n')]));
        }
        inspections += 1;
        reply(res, 200, inspections < 2 ? { Running: true, ExitCode: null } : { Running: false, ExitCode: 3 });
      };
      await expect(docker.exec('c1', ['rcon-cli', 'list'], { timeout: 5_000 })).resolves.toEqual({ stdout: 'There are 0 players online\n', stderr: 'warn\n', exitCode: 3 });
      expect(calls[0]).toBe('POST /containers/c1/exec {"AttachStdout":true,"AttachStderr":true,"Cmd":["rcon-cli","list"]}');
      expect(calls[1]).toBe('POST /exec/e1/start {"Detach":false,"Tty":false}');
    });

    it('gives up waiting on an exec that never reports an exit code', async () => {
      handler = (req, _body, res) => {
        if (req.url === '/containers/c1/exec') return reply(res, 201, { Id: 'e2' });
        if (req.url === '/exec/e2/start') return reply(res, 200, '');
        reply(res, 200, { Running: true, ExitCode: null });
      };
      await expect(docker.exec('c1', ['true'])).resolves.toEqual({ stdout: '', stderr: '', exitCode: null });
    });

    it('streams container events line by line until the daemon ends the stream', async () => {
      handler = (_req, _body, res) => {
        res.writeHead(200);
        res.write('{"Action":"start","Actor":{"ID":"c1","Attributes":{"name":"srv"}}}\n{"Action":"di');
        setTimeout(() => res.end('e","Actor":{"ID":"c1","Attributes":{}}}\n\n'), 20);
      };
      const events: string[] = [];
      await docker.events((event) => events.push(`${event.Action}:${event.Actor.ID}`), new AbortController().signal);
      expect(events).toEqual(['start:c1', 'die:c1']);
      expect(decodeURIComponent(calls[0])).toBe('GET /events?filters={"type":["container"],"event":["create","start","restart","die","stop","kill","pause","unpause","destroy"]}');
    });

    it('rejects events on daemon errors, unreadable lines and aborts', async () => {
      handler = (_req, _body, res) => reply(res, 500, { message: 'down' });
      await expect(docker.events(() => {}, new AbortController().signal)).rejects.toThrow('failed with 500');

      handler = (_req, _body, res) => {
        res.writeHead(200);
        res.write('not json\n');
      };
      await expect(docker.events(() => {}, new AbortController().signal)).rejects.toThrow();

      const controller = new AbortController();
      handler = (_req, _body, res) => {
        res.writeHead(200);
        res.write('');
        setTimeout(() => controller.abort(), 20);
      };
      await expect(docker.events(() => {}, controller.signal)).rejects.toThrow(/abort/i);
    });

    it('aborts an exec past its timeout', async () => {
      handler = (req, _body, res) => {
        if (req.url === '/containers/c1/exec') return reply(res, 201, { Id: 'e3' });
        res.writeHead(200);
        res.write(frame(1, 'partial'));
      };
      await expect(docker.exec('c1', ['sleep', '60'], { timeout: 100 })).rejects.toThrow(/abort/i);
    });
  });
});
