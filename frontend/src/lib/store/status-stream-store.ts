import { create } from "zustand";
import { getAllServersStatus } from "@/services/docker/fetchs";
import { getPublicEnv } from "@/lib/public-env";

type Status = "running" | "stopped" | "starting" | "not_found";

interface StatusStreamState {
  statuses: Record<string, Status>;
  // False while the stream is down: consumers fall back to polling then.
  connected: boolean;
}

export const useStatusStreamStore = create<StatusStreamState>(() => ({ statuses: {}, connected: false }));

const MIN_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;

// One EventSource per tab, shared by every consumer and held only while the tab is visible:
// browsers allow six HTTP/1.1 connections per origin, so hidden tabs must not keep one each.
let consumers = 0;
let source: EventSource | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retryDelay = MIN_RETRY_MS;
let generation = 0;

const merge = (statuses: Record<string, Status>) => useStatusStreamStore.setState((state) => ({ statuses: { ...state.statuses, ...statuses } }));

function close() {
  generation += 1;
  clearTimeout(retryTimer);
  source?.close();
  source = null;
  useStatusStreamStore.setState({ connected: false });
}

function retry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(open, retryDelay);
  retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
}

async function open() {
  close();
  const current = generation;
  if (consumers === 0 || document.hidden) return;

  // EventSource cannot refresh an expired session; this request goes through axios, which can.
  try {
    merge(await getAllServersStatus());
  } catch {
    if (current === generation) retry();
    return;
  }
  if (current !== generation) return;

  const stream = new EventSource(`${getPublicEnv("NEXT_PUBLIC_BACKEND_URL")}/servers/status-events`, { withCredentials: true });
  source = stream;
  stream.addEventListener("snapshot", (event) => {
    merge(JSON.parse((event as MessageEvent<string>).data));
    retryDelay = MIN_RETRY_MS;
    useStatusStreamStore.setState({ connected: true });
  });
  stream.addEventListener("status", (event) => {
    const { serverId, status } = JSON.parse((event as MessageEvent<string>).data) as { serverId: string; status: Status };
    merge({ [serverId]: status });
  });
  // Also fires when the backend ends the stream (every 10 minutes): reconnect through open(),
  // not the browser's own retry, so the session gets refreshed first.
  stream.onerror = () => {
    if (source !== stream) return;
    close();
    retry();
  };
}

const onVisibility = () => (document.hidden ? close() : open());

// Returns the release function; the stream closes with the last consumer.
export function acquireStatusStream(): () => void {
  consumers += 1;
  if (consumers === 1) {
    document.addEventListener("visibilitychange", onVisibility);
    void open();
  }
  return () => {
    consumers -= 1;
    if (consumers === 0) {
      document.removeEventListener("visibilitychange", onVisibility);
      close();
    }
  };
}
