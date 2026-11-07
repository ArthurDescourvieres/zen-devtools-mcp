/**
 * Zen-specific tab listing tool for MCP
 */

import { successResponse, errorResponse } from '../utils/response-helpers.js';
import { findZenSessionFile, readZenSession } from '../firefox/zen-session.js';
import type { ZenSessionTab } from '../firefox/zen-session.js';
import type { McpToolResponse } from '../types/common.js';

export const listZenTabsTool = {
  name: 'list_zen_tabs',
  description:
    "List every Zen tab, grouped by space and folder, including pinned tabs, essentials, unloaded tabs and other spaces. Read-only, tabs stay unloaded. Reads Zen's session file, so very recent changes may be missing.",
  inputSchema: {
    type: 'object',
    properties: {
      space: {
        type: 'string',
        description: 'Only list this space (case-insensitive substring)',
      },
    },
  },
};

const MAX_TITLE_LENGTH = 60;
const MAX_URL_LENGTH = 200;

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.substring(0, max)}...` : text;
}

/**
 * Pair each session tab with a live tab index by URL. Each live tab is used once
 * so that duplicate URLs do not share an index.
 */
export function matchLiveTabs(
  tabs: ZenSessionTab[],
  liveUrls: string[]
): Map<ZenSessionTab, number> {
  const available = new Map<string, number[]>();
  liveUrls.forEach((url, index) => {
    available.set(url, [...(available.get(url) ?? []), index]);
  });

  const matches = new Map<ZenSessionTab, number>();
  for (const tab of tabs) {
    const index = available.get(tab.url)?.shift();
    if (index !== undefined) {
      matches.set(tab, index);
    }
  }
  return matches;
}

export function formatZenTabs(
  tabs: ZenSessionTab[],
  matches: Map<ZenSessionTab, number>,
  savedAt: Date,
  now: Date = new Date()
): string {
  const age = Math.max(0, Math.round((now.getTime() - savedAt.getTime()) / 1000));
  const lines = [
    `${tabs.length} tabs, session saved ${age}s ago. [n] = loaded, usable with select_page. Others are unloaded: open their URL with new_page. * = pinned.`,
  ];

  const sections = new Map<string, ZenSessionTab[]>();
  for (const tab of tabs) {
    const section = tab.essential ? 'Essentials' : `Space: ${tab.space ?? 'unknown'}`;
    sections.set(section, [...(sections.get(section) ?? []), tab]);
  }

  for (const [section, sectionTabs] of sections) {
    lines.push('', section);
    let currentFolder = '';
    for (const tab of sectionTabs) {
      const folder = tab.folders.join(' / ');
      if (folder !== currentFolder) {
        if (folder) {
          lines.push(`  ${folder}/`);
        }
        currentFolder = folder;
      }
      const index = matches.get(tab);
      const marker = `${index === undefined ? '' : `[${index}] `}${tab.pinned && !tab.essential ? '*' : ''}`;
      const indent = folder ? '    ' : '  ';
      lines.push(
        `${indent}${marker}${truncate(tab.title, MAX_TITLE_LENGTH)} - ${truncate(tab.url, MAX_URL_LENGTH)}`
      );
    }
  }

  return lines.join('\n');
}

export async function handleListZenTabs(args: unknown): Promise<McpToolResponse> {
  try {
    const { space } = (args ?? {}) as { space?: string };

    const { getFirefox } = await import('../index.js');
    const firefox = await getFirefox();

    let profilePath: string | undefined;
    try {
      const capabilities = await firefox.getDriver().getCapabilities();
      profilePath = capabilities.get('moz:profile') as string | undefined;
    } catch {
      profilePath = undefined;
    }
    const file = findZenSessionFile(profilePath);
    if (!file) {
      throw new Error('Zen session file not found');
    }

    const session = readZenSession(file);
    const filter = space?.toLowerCase();
    const tabs = filter
      ? session.tabs.filter((tab) => tab.space?.toLowerCase().includes(filter))
      : session.tabs;

    await firefox.refreshTabs();
    const liveUrls = firefox.getTabs().map((tab: { url: string }) => tab.url);
    return successResponse(formatZenTabs(tabs, matchLiveTabs(tabs, liveUrls), session.savedAt));
  } catch (error) {
    return errorResponse(error as Error);
  }
}
