import { useEffect, useId, useRef, useState } from "react";
import Image from "next/image";
import styles from "./item-creator.module.css";
import { Check, Gauge, Hammer, Plus, Send, Sparkles, Sword, UserRound, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useLanguage } from "@/lib/hooks/useLanguage";
import { executeServerCommand, getOnlinePlayers } from "@/services/docker/fetchs";
import { queueItem } from "@/services/players/item-deliveries.service";
import { ItemDeliveryHistory, deliveryStatus } from "./item-delivery-history";
import { Slot as InventorySlot } from "../players/PlayerInventory";
import { humanizeId } from "../players/player-format";
import { giveItemCommand } from "./item-command";
import { choices, defaultAttack, incompatible, presets, supportsAttack, type Enchantment, type Levels } from "./item-catalog";

interface Props {
  serverId: string;
  rconPort: string;
  rconPassword: string;
  version: string;
  textureVersion?: string;
  running: boolean;
  onDismiss: () => void;
  trigger: HTMLButtonElement;
  recipient?: string;
}

const art = ["diamond-sword", "diamond-pickaxe", "diamond_axe", "bow", "diamond_chestplate"];
const items = ["diamond_sword", "netherite_sword", "iron_sword", "diamond_pickaxe", "diamond_axe", "diamond_shovel", "netherite_pickaxe", "netherite_axe", "netherite_shovel", "bow", "diamond_chestplate", "diamond_boots", "diamond", "golden_apple"] as const;
type DeliveryReply = { kind: "delivered"; player: string; count: number; itemName: string; item?: (typeof items)[number] } | { kind: "server"; text: string };

export function ItemCreator({ serverId, rconPort, rconPassword, version, textureVersion = version, running, recipient, onDismiss, trigger }: Props) {
  const { t, language } = useLanguage();
  const id = useId();
  const [onlineNames, setOnlineNames] = useState<string[] | null>(null);
  useEffect(() => {
    if (!running) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const result = await getOnlinePlayers(serverId, rconPort, rconPassword);
        if (active) setOnlineNames(result.players);
      } catch {
        if (active) setOnlineNames([]);
      } finally {
        if (active) timer = setTimeout(refresh, 30000);
      }
    };
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [serverId, running, rconPort, rconPassword]);
  const players = running ? onlineNames ?? [] : [];
  const disabled = !rconPort || (running && onlineNames === null);
  const [target, setTarget] = useState("");
  const [item, setItem] = useState<string>(presets[0].item);
  const [draftItem, setDraftItem] = useState(item);
  const [count, setCount] = useState("1");
  const [levels, setLevels] = useState<Levels>(presets[0].levels);
  const [stats, setStats] = useState<{ damage?: string; speed?: string }>({});
  const base = defaultAttack(item);
  const combat = base && supportsAttack(version);
  const damage = stats.damage ?? String(base?.damage ?? "");
  const speed = stats.speed ?? String(base?.speed ?? "");
  const attack = combat && (damage === "" || speed === "" || Number(damage) !== base.damage || Number(speed) !== base.speed)
    ? { damage: damage.trim() ? Number(damage) : NaN, speed: speed.trim() ? Number(speed) : NaN } : undefined;
  const selectItem = (value: string, defaults?: Levels) => {
    setDraftItem(value);
    if (!defaults && value.replace(/^minecraft:/, "") === item.replace(/^minecraft:/, "")) return;
    setItem(value);
    setStats({});
    const allowed = choices(value);
    setLevels(defaults ?? Object.fromEntries(Object.entries(levels).filter(([key]) => allowed.some((entry) => entry === key))));
    setReply(null);
  };
  const [reply, setReply] = useState<DeliveryReply | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const player = recipient ?? target.trim();
  const [refresh, setRefresh] = useState(0);
  const request = useRef<{ command: string; id: string } | null>(null);
  const offline = Boolean(player) && !players.some((name) => name.toLowerCase() === player.toLowerCase());
  const command = giveItemCommand(player, item.trim(), Number(count), levels, version, attack);
  const template = presets.find((preset) => preset.item === item.replace(/^minecraft:/, ""));
  const itemId = item.includes(":") ? item : "minecraft:" + item;
  const active = choices(item).filter((key) => (levels[key] ?? 0) > 0);
  const enchantments = active.map((key) => ({ id: "minecraft:" + key, level: levels[key]! }));
  const available = choices(item);
  const editing = available.filter((key) => levels[key] !== undefined && levels[key] !== 0);
  const changeLevel = (key: Enchantment, value: number) => {
    const opposite = incompatible[key];
    setLevels({ ...levels, ...(value > 0 && opposite ? { [opposite]: 0 } : {}), [key]: value });
    setReply(null);
  };
  const enqueue = async () => {
    if (request.current?.command !== command) {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      request.current = { command, id: Array.from(bytes, (n) => n.toString(16).padStart(2, "0")).join("") };
    }
    const row = await queueItem(serverId, request.current.id, command);
    request.current = null;
    setReply({ kind: "server", text: t(row.status === "pending" ? "deliveryQueued" : deliveryStatus[row.status]) + " · " + row.player });
    setRefresh((n) => n + 1);
  };
  const deliver = async () => {
    if (!command || pending.current || disabled) return;
    pending.current = true;
    setBusy(true);
    try {
      if (offline || request.current?.command === command) {
        await enqueue();
        return;
      }
      const result = await executeServerCommand(serverId, { command, rconPort, rconPassword });
      const given = /^Gave (\d+) \[(.+)\] to ([A-Za-z0-9_]{1,16})$/i.exec(result.output.trim());
      if (result.success && given && Number(given[1]) === Number(count) && given[3].toLowerCase() === player.toLowerCase()) {
        const knownItem = items.find((key) => "minecraft:" + key === itemId.trim());
        setReply({ kind: "delivered", player: given[3], count: Number(given[1]), itemName: given[2], item: knownItem });
      } else if (/^(?:Execution failed:\s*)?No player was found[.!]?$/i.test(result.output.trim())) {
        await enqueue();
      } else {
        setReply({ kind: "server", text: result.output || t(result.success ? "consoleReplyReceived" : "errorExecutingCommand") });
      }
    } catch {
      setReply({ kind: "server", text: t("errorExecutingCommand") });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !pending.current) onDismiss(); }}>
      <DialogContent onCloseAutoFocus={(event) => { event.preventDefault(); trigger.focus(); }} className={styles.dialog} onKeyDown={(event) => { if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault(); }}>
        <header className={styles.header}>
          <Hammer size={22} aria-hidden="true" />
          <DialogTitle className={styles.title}>{t("createItem")}</DialogTitle>
          <DialogDescription className="sr-only">{t("itemCreatorHint")}</DialogDescription>
        </header>
        <div className={styles.scroll}>
          <fieldset className={styles.workspace} disabled={busy} onChange={() => setReply(null)}>
            <div className={styles.shelf} role="group" aria-label={t("itemTemplate")}>
              {presets.map((preset, index) => (
                <button type="button" key={preset.item} aria-pressed={template?.item === preset.item} onClick={() => selectItem(preset.item, preset.levels)}>
                  <Image src={`/images/${art[index]}.webp`} alt="" width={32} height={32} unoptimized />
                  <span>{t(preset.key)}</span>
                  {template?.item === preset.item && <Check size={12} aria-hidden="true" />}
                </button>
              ))}
            </div>
            <div className={styles.body}>
              <aside className={styles.specimen} aria-label={t("preview")}>
                <div className={styles.stage}>
                  <div className={styles.sprite}>
                    <InventorySlot key={itemId} version={/^\d/.test(textureVersion) ? textureVersion : null} item={{ slot: 0, id: itemId, count: 1, enchantments: enchantments.length ? enchantments : undefined }} />
                  </div>
                  <Image className={styles.anvil} src="/images/anvil.webp" alt="" width={84} height={84} unoptimized />
                </div>
                <div className={styles.caption}>
                  <h3>{template ? t(template.key) : humanizeId(itemId)}</h3>
                  <code>{itemId}</code>
                  {active.length > 0 && <ul>{active.map((key) => <li key={key}>{t(key)} <strong>{levels[key]}</strong></li>)}</ul>}
                </div>
              </aside>
              <div className={styles.controls}>
                <div className={styles.itemFields}>
                  <label>{t("itemIdentifier")}<Input maxLength={180} value={draftItem} list={id + "-items"} onChange={(e) => setDraftItem(e.target.value)}
                    onBlur={() => selectItem(draftItem.trim())} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} className="font-mono" /></label>
                  <datalist id={id + "-items"}>{items.map((key) => <option key={key} value={key} />)}</datalist>
                  <label>{t("itemQuantity")}<Input type="number" min={1} max={64} value={count} onChange={(e) => setCount(e.target.value)} /></label>
                </div>
                {base && <fieldset className={styles.group}><legend>{t("combatStats")}</legend>
                  {combat ? <div className={styles.combat}>
                    <label><Sword aria-hidden="true" size={17} /><span>{t("attackDamage")}</span><Input type="number" min={0} max={2048} step="any" value={damage} onChange={(e) => setStats({ ...stats, damage: e.target.value })} /></label>
                    <label><Gauge aria-hidden="true" size={17} /><span>{t("attackSpeed")}</span><Input type="number" min={0.001} max={1024} step="any" value={speed} onChange={(e) => setStats({ ...stats, speed: e.target.value })} /></label>
                  </div> : <p>Java 1.21.5+</p>}
                </fieldset>}
                <fieldset className={styles.group}><legend>{t("itemEnchants")}</legend>
                  {editing.map((key) => <div className={styles.enchant} key={key}>
                    <Sparkles size={16} aria-hidden="true" />
                    <label htmlFor={id + key}>{t(key)}</label>
                    <Input id={id + key} type="number" min={0} max={255} value={Number.isNaN(levels[key]) ? "" : levels[key]} onChange={(e) => changeLevel(key, e.target.valueAsNumber)} />
                    <button type="button" aria-label={t("remove") + " · " + t(key)} onClick={() => changeLevel(key, 0)}><X size={16} /></button>
                  </div>)}
                  <div className={styles.additions}>{available.filter((key) => !editing.includes(key)).map((key) =>
                    <button type="button" key={key} onClick={() => changeLevel(key, 1)} aria-label={t("addEnchantment") + " · " + t(key)}><Plus size={13} />{t(key)}</button>
                  )}</div>
                </fieldset>
                {/^[A-Za-z0-9_]{1,16}$/.test(player) && <ItemDeliveryHistory key={serverId + ":" + player} serverId={serverId} player={player} refresh={refresh} />}
                {command && <details className={styles.details}><summary>{t("commandConsole")}</summary><code>{command}</code></details>}
              </div>
            </div>
          </fieldset>
        </div>
        <footer className={styles.footer}>
          <div className={styles.recipient}><UserRound aria-hidden="true" size={18} />
            {recipient ? <span>{t("playerName")}<strong>{recipient}</strong></span> : <label>{t("playerName")}<Input value={target} list={id + "-players"} onChange={(e) => { setTarget(e.target.value); setReply(null); }} disabled={busy} placeholder="Steve" /></label>}
            <datalist id={id + "-players"}>{players.map((name) => <option key={name} value={name} />)}</datalist>
          </div>
          <Button type="button" variant="minepanel" disabled={!command || busy || disabled} onClick={deliver}><Send />{t(busy ? "sending" : offline ? "queueOnJoin" : "deliverItem")}</Button>
          <div role="status" aria-atomic="true" className={styles.status}>
            {reply?.kind === "delivered" ? (
              <div className={styles.receipt}>
                <Check size={18} aria-hidden="true" />
                <div><strong>{t("itemDelivered")}</strong>
                  <p>{t("itemDeliverySummary").replace("{player}", reply.player).replace("{count}", reply.count.toLocaleString(language)).replace("{item}", () => reply.item ? t(`itemName_${reply.item}`) : reply.itemName)}</p>
                </div>
              </div>
            ) : reply?.text || (!command && player ? t("invalidItemDraft") : "")}
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
