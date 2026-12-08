// Bedrock 1.21.130 prints the count and names on two lines. Some builds put
// them on one line. A log message or chat following the header is not a name.
export function parseBedrockPlayerList(logs: string) {
  const lines = logs.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index--) {
    const match = /^(?:\[[^\]]+ INFO\] )?There are (\d+)\/(\d+) players online:[ \t]*(.*)$/i.exec(lines[index]);
    if (!match) continue;
    const online = Number(match[1]);
    const max = Number(match[2]);
    if (online === 0) return { online, max, players: [] };
    const names = (match[3] || lines[index + 1] || '').split(',').map((name) => name.trim());
    const complete = names.length === online && names.every((name) => /^[\p{L}\p{M}\p{N}_# -]{1,64}$/u.test(name));
    return { online, max, players: complete ? names : [] };
  }
  return null;
}
