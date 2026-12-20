import http from 'node:http';

// Talks to the Docker Engine API over its unix socket. Every status, stats, logs and RCON poll
// used to spawn a `docker` CLI process; `docker stats --no-stream` alone blocked ~1s waiting for
// a second CPU sample. Compose stays on the CLI: it is a client-side tool with no daemon API.

const READ_TIMEOUT_MS = 15_000;
const STATS_SAMPLE_TTL_MS = 10 * 60_000;
// The dashboard and the metrics sampler can ask within milliseconds of each other; a window
// that short measures noise, so they share the last answer instead.
const STATS_REUSE_MS = 2_000;
// Gap between the two first samples when the daemon does not take the earlier one itself (Podman).
const STATS_FIRST_GAP_MS = 1_000;

export interface ContainerInfo {
  Id: string;
  State: { Status: string; Running: boolean; ExitCode: number; StartedAt: string };
}

export interface ContainerSummary {
  Id: string;
  Names: string[];
  State: string;
  Labels: Record<string, string>;
}

export interface ProcessOutput {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

export interface ContainerStats {
  cpuUsage: string;
  memoryUsage: string;
  memoryLimit: string;
}

interface RawStats {
  read: string;
  preread?: string;
  cpu_stats: { cpu_usage: { total_usage: number } };
  precpu_stats: { cpu_usage: { total_usage: number } };
  memory_stats: { usage?: number; limit?: number; stats?: Record<string, number> };
}

interface Response {
  status: number;
  body: Buffer;
}

// Same daemon the CLI would reach: a unix socket, or plain tcp:// (e.g. a docker socket proxy).
export function endpoint(env = process.env): { socketPath: string } | { host: string; port: number } {
  const host = env.DOCKER_HOST;
  if (host?.startsWith('tcp://')) {
    const url = new URL(host.replace('tcp://', 'http://'));
    return { host: url.hostname, port: Number(url.port) || 2375 };
  }
  return { socketPath: host?.startsWith('unix://') ? host.slice('unix://'.length) : '/var/run/docker.sock' };
}

function request(method: string, path: string, options: { body?: unknown; timeout?: number } = {}): Promise<Response> {
  const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        ...endpoint(),
        path,
        method,
        headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
        signal: options.timeout ? AbortSignal.timeout(options.timeout) : undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks);
          const status = res.statusCode ?? 0;
          if (status >= 400) {
            reject(new Error(errorMessage(body) || `Docker API ${method} ${path} failed with ${status}`));
            return;
          }
          resolve({ status, body });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

function errorMessage(body: Buffer): string {
  try {
    return (JSON.parse(body.toString()) as { message?: string }).message ?? '';
  } catch {
    return body.toString().trim();
  }
}

async function json<T>(method: string, path: string, options: { body?: unknown; timeout?: number } = {}): Promise<T> {
  const { body } = await request(method, path, options);
  return (body.length ? JSON.parse(body.toString()) : undefined) as T;
}

// Containers without a TTY send each chunk behind an 8-byte header (stream type, 3 zero bytes,
// big-endian length); TTY containers send raw text. Text never starts with [0-2, 0, 0, 0].
export function demux(buffer: Buffer): { stdout: string; stderr: string } {
  if (buffer.length < 8 || buffer[0] > 2 || buffer[1] !== 0 || buffer[2] !== 0 || buffer[3] !== 0) {
    return { stdout: buffer.toString(), stderr: '' };
  }
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let offset = 0;
  while (offset + 8 <= buffer.length) {
    const size = buffer.readUInt32BE(offset + 4);
    const frame = buffer.subarray(offset + 8, offset + 8 + size);
    (buffer[offset] === 2 ? stderr : stdout).push(frame);
    offset += 8 + size;
  }
  return { stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

const DURATION_UNITS: Record<string, number> = { ns: 1e-6, us: 1e-3, µs: 1e-3, ms: 1, s: 1000, m: 60_000, h: 3_600_000 };

// The API only takes Unix timestamps; the CLI also took RFC 3339 times and Go durations, which
// is what the logs endpoints accept (`LOGS_SINCE_PATTERN` in the controller).
export function toUnixTimestamp(value: string, now = Date.now()): string {
  if (/^\d+(\.\d+)?$/.test(value)) return value;

  const duration = [...value.matchAll(/(\d+)(ns|us|µs|ms|s|m|h)/g)];
  if (duration.length > 0 && duration.map((part) => part[0]).join('') === value) {
    const ms = duration.reduce((total, [, amount, unit]) => total + Number(amount) * DURATION_UNITS[unit], 0);
    return fromMillis(now - ms);
  }

  // Date.parse keeps milliseconds only; the fraction is carried over to nanoseconds by hand.
  const match = /^(.+T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(.*)$/.exec(value);
  const seconds = match ? Math.floor(Date.parse(`${match[1]}${match[3]}`) / 1000) : Number.NaN;
  if (!Number.isFinite(seconds)) throw new Error(`Invalid timestamp: ${value}`);
  return `${seconds}.${(match[2] ?? '').padEnd(9, '0')}`;
}

function fromMillis(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${seconds}.${String(Math.round((ms - seconds * 1000) * 1e6)).padStart(9, '0')}`;
}

// go-units BytesSize, which `docker stats` prints: binary units, 4 significant digits.
export function bytesSize(bytes: number): string {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${Number(size.toPrecision(4))}${units[unit]}`;
}

// CPU time in nanoseconds and when the daemon read it, in milliseconds.
interface CpuSample {
  cpu: number;
  readAt: number;
}

const previousSamples = new Map<string, CpuSample & { at: number; stats: ContainerStats }>();

function cpuSample(raw: RawStats): CpuSample {
  return { cpu: raw.cpu_stats.cpu_usage.total_usage, readAt: Date.parse(raw.read) };
}

// The earlier sample Docker takes ~1s before a non-one-shot read. Podman takes none and sends
// Go's zero time (year 1) as `preread`.
function daemonPreSample(raw: RawStats): CpuSample | undefined {
  const readAt = Date.parse(raw.preread ?? '');
  return readAt > 0 ? { cpu: raw.precpu_stats.cpu_usage.total_usage, readAt } : undefined;
}

// CPU time over wall time, so 100% is one core, as in `docker stats`. The CLI divides by
// `system_cpu_usage` and multiplies by the CPU count; Docker counts idle time there, so that is
// the same ratio. Podman only counts busy time, which would put any container that does most of
// the host's work at ~100% of every core, however idle the host is.
export function formatStats(raw: RawStats, previous?: CpuSample): ContainerStats {
  const { cpu, readAt } = cpuSample(raw);
  const cpuDelta = previous ? cpu - previous.cpu : 0;
  const elapsedMs = previous ? readAt - previous.readAt : 0;
  const cpuPercent = elapsedMs > 0 && cpuDelta > 0 ? (cpuDelta / (elapsedMs * 1e6)) * 100 : 0;

  const memory = raw.memory_stats;
  const usage = memory.usage ?? 0;
  const inactive = memory.stats?.total_inactive_file ?? memory.stats?.inactive_file;
  const used = inactive !== undefined && inactive < usage ? usage - inactive : usage;

  return { cpuUsage: `${cpuPercent.toFixed(2)}%`, memoryUsage: bytesSize(used), memoryLimit: bytesSize(memory.limit ?? 0) };
}

export interface ContainerEvent {
  Action: string;
  Actor: { ID: string; Attributes: Record<string, string> };
}

const STATE_EVENTS = ['create', 'start', 'restart', 'die', 'stop', 'kill', 'pause', 'unpause', 'destroy'];

export const docker = {
  inspect(id: string): Promise<ContainerInfo> {
    return json<ContainerInfo>('GET', `/containers/${encodeURIComponent(id)}/json`, { timeout: READ_TIMEOUT_MS });
  },

  // Stopped ones too; `filters` as the Engine API takes them, e.g. { status: ['running'] }.
  listContainers(filters?: Record<string, string[]>): Promise<ContainerSummary[]> {
    const query = filters ? `&filters=${encodeURIComponent(JSON.stringify(filters))}` : '';
    return json<ContainerSummary[]>('GET', `/containers/json?all=1${query}`, { timeout: READ_TIMEOUT_MS });
  },

  async findContainerIds(name: string): Promise<string[]> {
    const containers = await docker.listContainers({ name: [name] });
    return containers.map((container) => container.Id);
  },

  async stats(id: string): Promise<ContainerStats> {
    const now = Date.now();
    for (const [key, sample] of previousSamples) {
      if (now - sample.at > STATS_SAMPLE_TTL_MS) previousSamples.delete(key);
    }
    const previous = previousSamples.get(id);
    if (previous && now - previous.at < STATS_REUSE_MS) return previous.stats;
    const read = (query: string) => json<RawStats>('GET', `/containers/${encodeURIComponent(id)}/stats?${query}`, { timeout: READ_TIMEOUT_MS });

    // A one-shot read carries no earlier sample, so CPU is measured against the last one this
    // process took. The first read uses the daemon's own, or takes a second one if it has none.
    let raw = await read(previous ? 'stream=false&one-shot=true' : 'stream=false');
    let base: CpuSample | undefined = previous ?? daemonPreSample(raw);
    if (!base) {
      base = cpuSample(raw);
      await new Promise((resolve) => setTimeout(resolve, STATS_FIRST_GAP_MS));
      raw = await read('stream=false&one-shot=true');
    }
    const stats = formatStats(raw, base);
    previousSamples.set(id, { ...cpuSample(raw), at: now, stats });
    return stats;
  },

  async logs(id: string, options: { tail?: number; since?: string; until?: string; timeout?: number }): Promise<{ stdout: string; stderr: string }> {
    const query = new URLSearchParams({ stdout: '1', stderr: '1', timestamps: '1' });
    if (options.tail !== undefined) query.set('tail', String(options.tail));
    if (options.since) query.set('since', toUnixTimestamp(options.since));
    if (options.until) query.set('until', toUnixTimestamp(options.until));
    const { body } = await request('GET', `/containers/${encodeURIComponent(id)}/logs?${query}`, { timeout: options.timeout ?? READ_TIMEOUT_MS });
    return demux(body);
  },

  // Container state changes as they happen, one JSON object per line. Resolves when the daemon
  // ends the stream and rejects on errors; aborting the signal ends it.
  events(onEvent: (event: ContainerEvent) => void, signal: AbortSignal): Promise<void> {
    const filters = encodeURIComponent(JSON.stringify({ type: ['container'], event: STATE_EVENTS }));
    return new Promise((resolve, reject) => {
      const req = http.request({ ...endpoint(), path: `/events?filters=${filters}`, method: 'GET', signal }, (res) => {
        if ((res.statusCode ?? 0) >= 400) {
          res.resume();
          reject(new Error(`Docker API GET /events failed with ${res.statusCode}`));
          return;
        }
        let buffered = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buffered += chunk;
          let newline: number;
          while ((newline = buffered.indexOf('\n')) >= 0) {
            const line = buffered.slice(0, newline).trim();
            buffered = buffered.slice(newline + 1);
            try {
              if (line) onEvent(JSON.parse(line) as ContainerEvent);
            } catch (error) {
              // A throw inside a stream listener would be uncaught and take the process down.
              req.destroy(error as Error);
              return;
            }
          }
        });
        res.on('end', resolve);
        res.on('error', reject);
      });
      req.on('error', reject);
      req.end();
    });
  },

  // Like `docker exec` without -t: argv runs without a shell. A timeout stops the read, as
  // killing the CLI did; the process inside the container keeps running in both cases.
  async exec(id: string, cmd: string[], options: { timeout?: number } = {}): Promise<ProcessOutput> {
    const deadline = options.timeout ? Date.now() + options.timeout : undefined;
    const remaining = () => (deadline ? Math.max(1, deadline - Date.now()) : undefined);

    const created = await json<{ Id: string }>('POST', `/containers/${encodeURIComponent(id)}/exec`, {
      body: { AttachStdout: true, AttachStderr: true, Cmd: cmd },
      timeout: remaining() ?? READ_TIMEOUT_MS,
    });
    const { body } = await request('POST', `/exec/${created.Id}/start`, { body: { Detach: false, Tty: false }, timeout: remaining() });
    const output = demux(body);

    // The stream can close a moment before the daemon records the exit code.
    for (let attempt = 0; ; attempt += 1) {
      const state = await json<{ Running: boolean; ExitCode: number | null }>('GET', `/exec/${created.Id}/json`, { timeout: READ_TIMEOUT_MS });
      if (!state.Running || attempt >= 10) return { ...output, exitCode: state.Running ? null : state.ExitCode };
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  },
};
