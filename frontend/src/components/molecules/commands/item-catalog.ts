export const enchantments = {
  sharpness: 16, smite: 17, knockback: 19, fire_aspect: 20, looting: 21,
  efficiency: 32, fortune: 35, silk_touch: 33, unbreaking: 34, mending: 70,
  power: 48, punch: 49, flame: 50, infinity: 51,
  protection: 0, thorns: 7, feather_falling: 2,
} as const;
export type Enchantment = keyof typeof enchantments;
export type Levels = Partial<Record<Enchantment, number>>;
export const presets = [
  { key: "swordPreset", item: "diamond_sword", levels: { sharpness: 5 } },
  { key: "pickPreset", item: "diamond_pickaxe", levels: { efficiency: 10, fortune: 3, unbreaking: 3 } },
  { key: "axePreset", item: "diamond_axe", levels: { efficiency: 5 } },
  { key: "bowPreset", item: "bow", levels: { power: 5 } },
  { key: "armor", item: "diamond_chestplate", levels: { protection: 4 } },
] as const;

export function choices(item: string): Enchantment[] {
  const id = item.replace(/^minecraft:/, "");
  const options: Enchantment[] = [];
  if (/_(sword|axe)$/.test(id)) options.push("sharpness", "smite", "knockback", "fire_aspect", "looting");
  if (/_(pickaxe|axe|shovel|hoe)$/.test(id)) options.push("efficiency", "fortune", "silk_touch");
  if (id === "bow") options.push("power", "punch", "flame", "infinity");
  if (/_(helmet|chestplate|leggings|boots)$/.test(id)) options.push("protection", "thorns");
  if (id.endsWith("_boots")) options.push("feather_falling");
  return [...options, "unbreaking", "mending"];
}

export const incompatible: Partial<Record<Enchantment, Enchantment>> = {
  sharpness: "smite", smite: "sharpness", fortune: "silk_touch", silk_touch: "fortune", infinity: "mending", mending: "infinity",
};

export interface AttackStats { damage: number; speed: number }

// Total unenchanted stats for a player with the vanilla base of 1 damage and 4 attacks/s.
const meleeStats: Record<string, AttackStats> = {
  wooden_sword: { damage: 4, speed: 1.6 }, stone_sword: { damage: 5, speed: 1.6 },
  iron_sword: { damage: 6, speed: 1.6 }, golden_sword: { damage: 4, speed: 1.6 },
  diamond_sword: { damage: 7, speed: 1.6 }, netherite_sword: { damage: 8, speed: 1.6 },
  diamond_axe: { damage: 9, speed: 1 }, netherite_axe: { damage: 10, speed: 1 },
};
export function defaultAttack(item: string): AttackStats | undefined {
  const key = item.replace(/^minecraft:/, "");
  return Object.hasOwn(meleeStats, key) ? meleeStats[key] : undefined;
}
export function supportsAttack(version: string) {
  const old = /^1\.(\d+)(?:\.(\d+))?/.exec(version);
  return old ? Number(old[1]) > 21 || (old[1] === "21" && Number(old[2] ?? 0) >= 5) : /^(latest|release|\d{2}\.\d+)/i.test(version);
}
