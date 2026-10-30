/**
 * Unit tests for the Zen tab listing tool
 */

import { describe, it, expect } from 'vitest';
import { formatZenTabs, listZenTabsTool, matchLiveTabs } from '../../src/tools/zen-tabs.js';
import type { ZenSessionTab } from '../../src/firefox/zen-session.js';

function tab(overrides: Partial<ZenSessionTab>): ZenSessionTab {
  return {
    url: 'https://example.com/',
    title: 'Example',
    space: 'Chill',
    folders: [],
    pinned: false,
    essential: false,
    ...overrides,
  };
}

describe('list_zen_tabs', () => {
  it('has a space filter and no required argument', () => {
    expect(listZenTabsTool.name).toBe('list_zen_tabs');
    expect(listZenTabsTool.inputSchema.properties.space).toBeDefined();
    expect(listZenTabsTool.inputSchema).not.toHaveProperty('required');
  });

  describe('matchLiveTabs', () => {
    it('gives duplicate URLs distinct indexes', () => {
      const first = tab({ title: 'first' });
      const second = tab({ title: 'second' });
      const third = tab({ title: 'third' });

      const matches = matchLiveTabs(
        [first, second, third],
        ['https://example.com/', 'about:blank', 'https://example.com/']
      );

      expect(matches.get(first)).toBe(0);
      expect(matches.get(second)).toBe(2);
      expect(matches.has(third)).toBe(false);
    });
  });

  describe('formatZenTabs', () => {
    const savedAt = new Date('2026-01-01T00:00:00Z');
    const now = new Date('2026-01-01T00:00:12Z');

    it('groups by section and folder, and marks live and pinned tabs', () => {
      const essential = tab({ title: 'Mail', essential: true, space: null, pinned: true });
      const inFolder = tab({ title: 'Docs', folders: ['Parent', 'Child'], pinned: true });
      const loose = tab({ title: 'Loose' });
      const other = tab({ title: 'Other', space: 'Work' });

      const output = formatZenTabs(
        [essential, inFolder, loose, other],
        new Map([[inFolder, 3]]),
        savedAt,
        now
      );

      expect(output).toContain('4 tabs, session saved 12s ago');
      expect(output.split('\n').slice(1)).toEqual([
        '',
        'Essentials',
        '  Mail - https://example.com/',
        '',
        'Space: Chill',
        '  Parent / Child/',
        '    [3] *Docs - https://example.com/',
        '  Loose - https://example.com/',
        '',
        'Space: Work',
        '  Other - https://example.com/',
      ]);
    });

    it('truncates long titles', () => {
      const output = formatZenTabs([tab({ title: 'x'.repeat(80) })], new Map(), savedAt, now);
      expect(output).toContain(`${'x'.repeat(60)}... -`);
    });
  });
});
