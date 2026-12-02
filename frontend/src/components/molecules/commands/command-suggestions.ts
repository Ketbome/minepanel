interface Preset {
  command: string;
  label: string;
}

// The Java console runs as the server. Players can also type a name in any target slot.
const targets = ["@p", "@a", "@r"];
const modes = ["survival", "creative", "adventure", "spectator"];

export function commandSuggestions(input: string, presets: Preset[], players: string[] = []) {
  const text = input.trimStart().replace(/^\//, "");
  if (!text && !input.trim()) return [];
  const words = text.split(/\s+/);
  const index = words.length - 1;
  const fragment = words[index].toLowerCase();
  const prefix = input.slice(0, input.length - words[index].length);
  const name = words[0].toLowerCase();
  let options: string[] = [];
  let more = false;
  const recipients = [...players, ...targets];

  if (index === 0) {
    options = [...new Set([...presets.map(({ command }) => command.split(" ")[0]), "say", "give", "gamemode"])];
  } else if (name === "give") {
    if (index === 1) options = recipients;
    if (index === 2) {
      const items = presets.filter(({ command }) => command.startsWith("give @p ")).map(({ command }) => command.split(" ")[2]);
      options = [...new Set(["minecraft:diamond_pickaxe", ...items])];
    }
    if (index === 3) options = ["1", "16", "64"];
    more = index === 1;
  } else if (name === "gamemode") {
    if (index === 1) options = modes;
    if (index === 2) options = recipients;
    more = index === 1;
  }

  const targetSlot =
    (index === 1 && ["tellraw", "title", "spawnpoint", "tp", "kick", "ban", "clear"].includes(name)) ||
    (index === 2 && ["experience", "xp"].includes(name) && ["query", "add", "set"].includes(words[1])) ||
    (index === 2 && name === "execute" && ["at", "as"].includes(words[1]));
  if (targetSlot) {
    options = recipients;
    more = true;
  }
  const matches = options.filter((word) => word.toLowerCase().startsWith(fragment) || word.replace(/^minecraft:/, "").startsWith(fragment));
  if (targetSlot || matches.length || name === "give" || name === "gamemode" || name === "say" && index > 0) {
    return matches.slice(0, 5).map((word) => {
      const needsSpace = more || index === 0 && (word === "say" || presets.some(({ command }) => command.startsWith(word + " ")));
      return { command: prefix + word + (needsSpace ? " " : ""), label: "", display: word };
    }).filter((entry) => entry.command !== input);
  }

  // Keep localized preset lookup available for commands without argument suggestions.
  return presets.filter((entry) => entry.command.toLowerCase().includes(text.toLowerCase()) || entry.label.toLowerCase().includes(text.toLowerCase()))
    .slice(0, 5).map((entry) => ({ ...entry, display: entry.command }));
}
