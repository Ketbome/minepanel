import { useEffect } from "react";
import { acquireStatusStream, useStatusStreamStore } from "@/lib/store/status-stream-store";

// Live server statuses pushed by the backend. `connected` is false while the stream is down,
// which is when callers should keep polling.
export function useStatusStream() {
  useEffect(() => acquireStatusStream(), []);
  return useStatusStreamStore();
}
