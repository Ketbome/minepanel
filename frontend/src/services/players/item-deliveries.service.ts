import api from "../axios.service";

export interface ItemDelivery {
  id: string;
  player: string;
  item: string;
  count: number;
  status: "pending" | "delivered" | "unconfirmed" | "blocked";
  createdAt: string;
}

export async function queueItem(serverId: string, requestId: string, command: string) {
  const response = await api.post<ItemDelivery>(`/servers/${serverId}/item-deliveries`, { requestId, command });
  return response.data;
}

export async function listItemDeliveries(serverId: string, player: string) {
  const response = await api.get<ItemDelivery[]>(`/servers/${serverId}/item-deliveries`, { params: { player } });
  return response.data;
}
