/**
 * Unit tests for Zen session file reading
 */

import { describe, it, expect } from 'vitest';
import { decodeMozLz4, parseZenSession } from '@/firefox/zen-session.js';

function mozLz4(block: number[], size: number): Buffer {
  const header = Buffer.alloc(12);
  header.write('mozLz40\0', 0, 'latin1');
  header.writeUInt32LE(size, 8);
  return Buffer.concat([header, Buffer.from(block)]);
}

const ascii = (text: string) => [...Buffer.from(text)];

describe('decodeMozLz4', () => {
  it('decodes literals and overlapping matches', () => {
    const block = [0x32, ...ascii('abc'), 3, 0, 0x10, ...ascii('x')];
    expect(decodeMozLz4(mozLz4(block, 10)).toString()).toBe('abcabcabcx');
  });

  it('decodes extended literal lengths', () => {
    const text = 'a'.repeat(20);
    const block = [0xf0, 5, ...ascii(text)];
    expect(decodeMozLz4(mozLz4(block, 20)).toString()).toBe(text);
  });

  it('rejects a wrong magic number', () => {
    expect(() => decodeMozLz4(Buffer.from('not a session file'))).toThrow('Not a mozLz4 file');
  });

  it('rejects data that does not match the declared size', () => {
    expect(() => decodeMozLz4(mozLz4([0x10, ...ascii('a')], 2))).toThrow('Corrupt');
  });

  it('rejects a match pointing before the start of the output', () => {
    expect(() => decodeMozLz4(mozLz4([0x10, ...ascii('a'), 9, 0], 8))).toThrow('Corrupt');
  });
});

describe('parseZenSession', () => {
  const data = {
    spaces: [
      { uuid: 's1', name: 'Chill' },
      { uuid: 's2', name: 'Work' },
    ],
    folders: [
      { id: 'f1', name: 'Parent', parentId: null },
      { id: 'f2', name: 'Child', parentId: 'f1' },
    ],
    tabs: [
      {
        index: 1,
        entries: [
          { url: 'https://a.example/', title: 'A' },
          { url: 'https://a.example/next', title: 'A next' },
        ],
        pinned: true,
        zenWorkspace: 's1',
        groupId: 'f2',
      },
      { index: 1, entries: [{ url: 'https://b.example/' }], zenWorkspace: 's2' },
      { index: 1, entries: [{ url: 'https://c.example/', title: 'C' }], zenEssential: true },
      { index: 1, entries: [{ url: 'about:blank' }], zenIsEmpty: true, zenWorkspace: 's1' },
      { entries: [], zenWorkspace: 's1' },
    ],
  };

  it('uses the current history entry, not the latest one', () => {
    const { tabs } = parseZenSession(data);
    expect(tabs[0]).toMatchObject({ url: 'https://a.example/', title: 'A' });
  });

  it('resolves spaces and nested folders', () => {
    const { tabs, spaces } = parseZenSession(data);
    expect(spaces).toEqual(['Chill', 'Work']);
    expect(tabs[0]).toMatchObject({ space: 'Chill', folders: ['Parent', 'Child'], pinned: true });
  });

  it('falls back to the URL for untitled tabs', () => {
    expect(parseZenSession(data).tabs[1]!.title).toBe('https://b.example/');
  });

  it('marks essentials as belonging to no space', () => {
    expect(parseZenSession(data).tabs[2]).toMatchObject({ essential: true, space: null });
  });

  it('skips empty placeholder tabs and tabs without history', () => {
    expect(parseZenSession(data).tabs).toHaveLength(3);
  });

  it('survives a folder cycle', () => {
    const { tabs } = parseZenSession({
      folders: [
        { id: 'x', name: 'X', parentId: 'y' },
        { id: 'y', name: 'Y', parentId: 'x' },
      ],
      tabs: [{ index: 1, entries: [{ url: 'https://a.example/' }], groupId: 'x' }],
    });
    expect(tabs[0]!.folders).toEqual(['Y', 'X']);
  });

  it('ignores anything other than URLs and titles', () => {
    const { tabs } = parseZenSession({
      tabs: [
        {
          index: 1,
          entries: [{ url: 'https://a.example/', title: 'A', csp: 'secret' }],
          storage: { token: 'secret' },
        },
      ],
    });
    expect(JSON.stringify(tabs)).not.toContain('secret');
  });
});
