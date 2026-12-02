import { useEffect, useState } from "react";
import { useLanguage } from "@/lib/hooks/useLanguage";
import { listItemDeliveries, type ItemDelivery } from "@/services/players/item-deliveries.service";

export const deliveryStatus = {
  pending: "deliveryPending",
  delivered: "itemDelivered",
  unconfirmed: "deliveryUnconfirmed",
  blocked: "deliveryBlocked",
} as const;

export function ItemDeliveryHistory({ serverId, player, refresh }: { serverId: string; player: string; refresh: number }) {
  const { t, language } = useLanguage();
  const [rows, setRows] = useState<ItemDelivery[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const latest = await listItemDeliveries(serverId, player);
        if (active) { setRows(latest); setFailed(false); }
      } catch { if (active) setFailed(true); }
      finally { if (active) timer = setTimeout(load, 10_000); }
    };
    timer = setTimeout(load, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [serverId, player, refresh]);
  if (failed) return <p className="text-xs text-amber-200">{t("queueLoadError")}</p>;
  if (!rows.length) return null;
  return <details open={refresh > 0 || undefined} className="text-sm">
    <summary className="cursor-pointer">{t("deliveryQueue")} ({rows.length})</summary>
    <ul className="mt-2 max-h-44 overflow-auto">{rows.map((row) =>
      <li key={row.id} className="border-t border-gray-700 py-2">
        <strong>{t(deliveryStatus[row.status])}</strong> · {row.count} × <code className="break-all">{row.item}</code>
        <time className="block text-xs text-gray-400" dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString(language)}</time>
      </li>
    )}</ul>
  </details>;
}
