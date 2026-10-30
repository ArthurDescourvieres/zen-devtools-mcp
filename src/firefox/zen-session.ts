/**
 * Read-only access to Zen's on-disk session file (spaces, folders, pinned and unloaded tabs).
 * Only tab URLs, titles and their organization are extracted.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SESSION_FILE = 'zen-sessions.jsonlz4';
const MOZ_LZ4_MAGIC = 'mozLz40\0';
const MOZ_LZ4_HEADER_SIZE = 12;

export interface ZenSessionTab {
  url: string;
  title: string;
  space: string | null;
  folders: string[];
  pinned: boolean;
  essential: boolean;
}

export interface ZenSession {
  spaces: string[];
  tabs: ZenSessionTab[];
}

export function decodeMozLz4(buffer: Buffer): Buffer {
  if (buffer.subarray(0, MOZ_LZ4_MAGIC.length).toString('latin1') !== MOZ_LZ4_MAGIC) {
    throw new Error('Not a mozLz4 file');
  }

  const size = buffer.readUInt32LE(MOZ_LZ4_MAGIC.length);
  const output = Buffer.alloc(size);
  let input = MOZ_LZ4_HEADER_SIZE;
  let written = 0;

  const readLength = (initial: number): number => {
    let length = initial;
    if (initial === 15) {
      let byte: number;
      do {
        byte = buffer[input++]!;
        length += byte;
      } while (byte === 255);
    }
    return length;
  };

  while (input < buffer.length) {
    const token = buffer[input++]!;

    const literalLength = readLength(token >> 4);
    if (written + literalLength > size || input + literalLength > buffer.length) {
      throw new Error('Corrupt mozLz4 data');
    }
    buffer.copy(output, written, input, input + literalLength);
    input += literalLength;
    written += literalLength;

    if (input >= buffer.length) {
      break;
    }

    const offset = buffer.readUInt16LE(input);
    input += 2;
    const matchLength = readLength(token & 15) + 4;
    if (offset === 0 || offset > written || written + matchLength > size) {
      throw new Error('Corrupt mozLz4 data');
    }
    // Byte by byte: a match may overlap the bytes it is producing
    for (let i = 0; i < matchLength; i++) {
      output[written] = output[written - offset]!;
      written++;
    }
  }

  if (written !== size) {
    throw new Error('Corrupt mozLz4 data');
  }
  return output;
}

export function parseZenSession(data: any): ZenSession {
  const spaces = new Map<string, string>(
    (data.spaces ?? []).map((space: any) => [space.uuid, space.name])
  );
  const folders = new Map<string, { name: string; parentId?: string | null }>(
    (data.folders ?? []).map((folder: any) => [folder.id, folder])
  );

  const folderPath = (id?: string | null): string[] => {
    const path: string[] = [];
    const seen = new Set<string>();
    for (
      let current = id;
      current && !seen.has(current);
      current = folders.get(current)?.parentId
    ) {
      seen.add(current);
      const folder = folders.get(current);
      if (folder) {
        path.unshift(folder.name);
      }
    }
    return path;
  };

  const tabs: ZenSessionTab[] = [];
  for (const tab of data.tabs ?? []) {
    const entries = tab.entries ?? [];
    const entry = entries[(tab.index ?? entries.length) - 1] ?? entries[entries.length - 1];
    if (tab.zenIsEmpty || !entry?.url) {
      continue;
    }
    tabs.push({
      url: entry.url,
      title: entry.title || entry.url,
      space: tab.zenEssential ? null : (spaces.get(tab.zenWorkspace) ?? null),
      folders: folderPath(tab.groupId),
      pinned: Boolean(tab.pinned),
      essential: Boolean(tab.zenEssential),
    });
  }

  return { spaces: [...spaces.values()], tabs };
}

function profileRoots(): string[] {
  const home = homedir();
  return [
    join(process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'zen', 'Profiles'),
    join(home, 'Library', 'Application Support', 'zen', 'Profiles'),
    join(home, '.zen'),
  ];
}

/**
 * Locate the session file, preferring the profile of the connected browser and
 * otherwise the most recently written one.
 */
export function findZenSessionFile(profilePath?: string | null): string | null {
  if (profilePath) {
    const file = join(profilePath, SESSION_FILE);
    if (existsSync(file)) {
      return file;
    }
  }

  let newest: { file: string; modified: number } | null = null;
  for (const root of profileRoots()) {
    if (!existsSync(root)) {
      continue;
    }
    for (const profile of readdirSync(root)) {
      const file = join(root, profile, SESSION_FILE);
      if (existsSync(file)) {
        const modified = statSync(file).mtimeMs;
        if (!newest || modified > newest.modified) {
          newest = { file, modified };
        }
      }
    }
  }
  return newest?.file ?? null;
}

export function readZenSession(file: string): ZenSession & { savedAt: Date } {
  const data = JSON.parse(decodeMozLz4(readFileSync(file)).toString('utf8'));
  return { ...parseZenSession(data), savedAt: statSync(file).mtime };
}
