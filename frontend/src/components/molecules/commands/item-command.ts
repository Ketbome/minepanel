import { enchantments, supportsAttack, type AttackStats, type Enchantment, type Levels } from "./item-catalog";

export function giveItemCommand(player: string, item: string, count: number, levels: Levels, version: string, attack?: AttackStats) {
  if (!/^[A-Za-z0-9_]{1,16}$/.test(player) || !/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(item)) return "";
  if (!Number.isInteger(count) || count < 1 || count > 64) return "";
  const values = Object.entries(levels);
  if (values.some(([key, level]) => !Object.hasOwn(enchantments, key) || !Number.isInteger(level) || level < 0 || level > 255)) return "";
  const entries = values.filter(([, level]) => level > 0).map(([key]) => key as Enchantment);
  if (attack && (!supportsAttack(version) || !Number.isFinite(attack.damage) || !Number.isFinite(attack.speed) ||
    attack.damage < 0 || attack.damage > 2048 || attack.speed < 0.001 || attack.speed > 1024)) return "";
  const match = /^1\.(\d+)(?:\.(\d+))?(?:$|[-+])/.exec(version);
  const minor = match ? Number(match[1]) : Infinity;
  const patch = Number(match?.[2] ?? 0);
  const id = item.includes(":") ? item : "minecraft:" + item;
  if (minor < 13 && entries.length) {
    const ench = entries.map((key) => `{id:${enchantments[key]}s,lvl:${levels[key]}s}`).join(",");
    return `give ${player} ${id} ${count} 0 {ench:[${ench}]}`;
  }
  let suffix = "";
  if (entries.length) {
    const map = entries.map((key) => key + ":" + levels[key]).join(",");
    if (minor < 20 || (minor === 20 && patch < 5)) {
      suffix = "{Enchantments:[" + entries.map((key) => `{id:"minecraft:${key}",lvl:${levels[key]}s}`).join(",") + "]}";
    } else if (minor === 20 || (minor === 21 && patch < 5)) {
      suffix = "[minecraft:enchantments={levels:{" + map + "}}]";
    } else {
      suffix = "[minecraft:enchantments={" + map + "}]";
    }
  }
  if (attack) {
    const modifiers = [["damage", attack.damage - 1], ["speed", Number((attack.speed - 4).toFixed(6))]].map(([attribute, amount]) =>
      `{type:"minecraft:attack_${attribute}",id:"minecraft:base_attack_${attribute}",amount:${amount},operation:"add_value",slot:"mainhand"}`
    );
    const component = "minecraft:attribute_modifiers=[" + modifiers.join(",") + "]";
    suffix = suffix ? suffix.slice(0, -1) + "," + component + "]" : "[" + component + "]";
  }
  return `give ${player} ${id}${suffix} ${count}`;
}
