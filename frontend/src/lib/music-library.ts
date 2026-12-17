import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

export const musicDir = () => path.resolve(process.env.MUSIC_DIR || path.join(process.cwd(), 'public', 'music'));

// Case-insensitive, numeric-aware ("2 -" before "10 -")
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });

export async function listTracks(): Promise<string[]> {
  try {
    const entries = await readdir(musicDir(), { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.mp3'))
      .map((e) => e.name)
      .sort(byName);
  } catch {
    return [];
  }
}

// Only names that are in the listing resolve, so a request can never leave the folder
export async function resolveTrack(name: string) {
  if (!(await listTracks()).includes(name)) return null;
  const file = path.join(musicDir(), name);
  return { file, size: (await stat(file)).size };
}
