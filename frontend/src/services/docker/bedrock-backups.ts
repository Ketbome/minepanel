import api from '../axios.service';

export interface BedrockSnapshot {
  id: string;
  world: string;
  createdAt: string;
  bytes: number;
}

const path = (serverId: string) => `/servers/${encodeURIComponent(serverId)}/backups/bedrock`;

export async function listBedrockSnapshots(serverId: string, signal?: AbortSignal) {
  return (await api.get<BedrockSnapshot[]>(path(serverId), { signal })).data;
}

export async function createBedrockSnapshot(serverId: string) {
  return (await api.post<BedrockSnapshot>(path(serverId))).data;
}

export async function restoreBedrockSnapshot(serverId: string, snapshotId: string) {
  return (await api.post<{ success: true; world: string; previousPath: string | null; cleanupPending: boolean }>(`${path(serverId)}/${encodeURIComponent(snapshotId)}/restore`)).data;
}

export async function deleteBedrockSnapshot(serverId: string, snapshotId: string) {
  await api.delete(`${path(serverId)}/${encodeURIComponent(snapshotId)}`);
}
