/**
 * Browser client backed by the Zen extension instead of Marionette.
 * Exposes the subset of the FirefoxClient surface that the page, snapshot,
 * input and screenshot tools use, so those tools work unchanged.
 */

import { log } from '../utils/logger.js';
import { formatSnapshotTree } from '../firefox/snapshot/formatter.js';
import type {
  Snapshot,
  SnapshotJson,
  InjectedScriptResult,
  UidEntry,
} from '../firefox/snapshot/types.js';
import type { SnapshotOptions } from '../firefox/snapshot/index.js';
import type { FirefoxLaunchOptions } from '../firefox/types.js';
import { ExtensionBridge } from './bridge.js';

const CONNECT_TIMEOUT_MS = 10000;

/**
 * One bridge per server process. It starts listening when the server starts and
 * keeps its port across clients, so a failed or reset connection never makes the
 * extension look for the server again.
 */
export const sharedBridge = new ExtensionBridge();

interface ExtensionTab {
  id: number;
  windowId: number;
  index: number;
  active: boolean;
  hidden: boolean;
  discarded?: boolean;
  revoked?: boolean;
  title?: string;
  url?: string;
  openedByClaude?: boolean;
}

interface TabEntry {
  actor: string;
  tabId: number;
  title: string;
  url: string;
}

function toEntry(tab: ExtensionTab): TabEntry {
  if (tab.revoked) {
    return { actor: String(tab.id), tabId: tab.id, title: '(access removed by the user)', url: '' };
  }
  return {
    actor: String(tab.id),
    tabId: tab.id,
    title: tab.title || 'Untitled',
    url: tab.url || '',
  };
}

function unsupported(feature: string): never {
  throw new Error(
    `${feature} is not available through the Zen extension. It needs Marionette (Zen started with the "Zen (Claude)" shortcut and the server without --extension).`
  );
}

export class ExtensionClient {
  private bridge = sharedBridge;
  private tabs: TabEntry[] = [];
  private currentTabId: number | null = null;
  private snapshotId = 0;
  private uidMap = new Map<string, UidEntry>();
  private zenVersion: string | null = null;
  private geckoVersion: string | null = null;

  constructor(private options: FirefoxLaunchOptions) {}

  async connect(): Promise<void> {
    const port = await this.bridge.listen();
    const connected = await this.bridge.waitForConnection(CONNECT_TIMEOUT_MS);
    if (!connected) {
      throw new Error(
        `The Zen extension did not connect (listening on port ${port}). Zen is closed, or the "Claude Bridge for Zen" extension is missing or disabled.`
      );
    }
    const hello = await this.bridge.request<{ browserVersion?: string }>('hello');
    this.geckoVersion = hello.browserVersion ?? null;
    log(`Connected to Zen through the extension (Gecko ${this.geckoVersion ?? '?'})`);
  }

  async isConnected(): Promise<boolean> {
    if (this.bridge.isConnected()) {
      return true;
    }
    return await this.bridge.waitForConnection(CONNECT_TIMEOUT_MS);
  }

  async close(): Promise<void> {
    this.tabs = [];
    this.currentTabId = null;
    this.uidMap.clear();
  }

  // ==========================================================================
  // Tabs
  // ==========================================================================

  async refreshTabs(): Promise<void> {
    const { tabs } = await this.bridge.request<{ tabs: ExtensionTab[] }>('listTabs');
    this.tabs = tabs.filter((tab) => !tab.hidden).map(toEntry);
  }

  getTabs(): TabEntry[] {
    return this.tabs;
  }

  getSelectedTabIdx(): number {
    const idx = this.tabs.findIndex((tab) => tab.tabId === this.currentTabId);
    return Math.max(idx, 0);
  }

  private indexOf(tabId: number): number {
    return this.tabs.findIndex((tab) => tab.tabId === tabId);
  }

  private setCurrent(tabId: number): void {
    if (this.currentTabId !== tabId) {
      this.currentTabId = tabId;
      this.clearSnapshot();
    }
  }

  private requireTab(): number {
    if (this.currentTabId === null) {
      throw new Error('No tab selected. Use select_user_tab, select_page or new_page first.');
    }
    return this.currentTabId;
  }

  async selectVisibleTab(): Promise<number> {
    const tab = await this.bridge.request<ExtensionTab>('userTab');
    this.setCurrent(tab.id);
    await this.refreshTabs();
    let idx = this.indexOf(tab.id);
    if (idx === -1) {
      this.tabs.push(toEntry(tab));
      idx = this.tabs.length - 1;
    }
    return idx;
  }

  async selectTab(index: number): Promise<void> {
    const tab = this.tabs[index];
    if (!tab) {
      throw new Error(`Page [${index}] not found`);
    }
    this.setCurrent(tab.tabId);
  }

  async createNewPage(url: string): Promise<number> {
    const tab = await this.bridge.request<ExtensionTab>('createTab', { url });
    this.setCurrent(tab.id);
    this.clearSnapshot();
    await this.refreshTabs();
    const idx = this.indexOf(tab.id);
    return idx === -1 ? this.tabs.length : idx;
  }

  async closeTab(index: number): Promise<void> {
    const tab = this.tabs[index];
    if (!tab) {
      throw new Error(`Page [${index}] not found`);
    }
    await this.bridge.request('closeTab', { tabId: tab.tabId });
    if (this.currentTabId === tab.tabId) {
      this.currentTabId = null;
      this.clearSnapshot();
    }
    await this.refreshTabs();
  }

  async navigate(url: string): Promise<void> {
    await this.bridge.request('navigate', { tabId: this.requireTab(), url });
    this.clearSnapshot();
  }

  async navigateBack(): Promise<void> {
    await this.bridge.request('history', { tabId: this.requireTab(), direction: 'back' });
    this.clearSnapshot();
  }

  async navigateForward(): Promise<void> {
    await this.bridge.request('history', { tabId: this.requireTab(), direction: 'forward' });
    this.clearSnapshot();
  }

  // ==========================================================================
  // Snapshot
  // ==========================================================================

  async takeSnapshot(options?: SnapshotOptions): Promise<Snapshot> {
    const tabId = this.requireTab();
    const snapshotId = ++this.snapshotId;
    this.uidMap.clear();

    const result = await this.bridge.request<InjectedScriptResult & { selectorError?: string }>(
      'snapshot',
      { tabId, snapshotId, options: options ?? {} }
    );
    if (result?.selectorError) {
      throw new Error(result.selectorError);
    }
    if (!result?.tree) {
      throw new Error('Failed to generate snapshot: Unknown error');
    }

    for (const entry of result.uidMap) {
      this.uidMap.set(entry.uid, entry);
    }

    const json: SnapshotJson = {
      root: result.tree,
      snapshotId,
      timestamp: Date.now(),
      truncated: result.truncated || false,
      uidMap: result.uidMap,
    };
    return { text: formatSnapshotTree(result.tree), json };
  }

  private resolveEntry(uid: string): UidEntry {
    const snapshotPart = parseInt(uid.split('_')[0] ?? '', 10);
    if (isNaN(snapshotPart)) {
      throw new Error(`Invalid UID format: ${uid}`);
    }
    if (snapshotPart !== this.snapshotId) {
      throw new Error(
        `This uid is from a stale snapshot (snapshot ${snapshotPart}, current ${this.snapshotId}). Take a fresh snapshot.`
      );
    }
    const entry = this.uidMap.get(uid);
    if (!entry) {
      throw new Error(`UID not found: ${uid}. Take a fresh snapshot first.`);
    }
    return entry;
  }

  private target(uid: string): { css: string; xpath?: string } {
    const entry = this.resolveEntry(uid);
    return entry.xpath ? { css: entry.css, xpath: entry.xpath } : { css: entry.css };
  }

  resolveUidToSelector(uid: string): string {
    return this.resolveEntry(uid).css;
  }

  clearSnapshot(): void {
    this.uidMap.clear();
  }

  // ==========================================================================
  // Input
  // ==========================================================================

  private async act(command: Record<string, unknown>): Promise<unknown> {
    return await this.bridge.request('act', { tabId: this.requireTab(), command });
  }

  async clickByUid(uid: string, dblClick = false): Promise<void> {
    await this.act({ action: 'click', target: this.target(uid), dblClick });
  }

  async hoverByUid(uid: string): Promise<void> {
    await this.act({ action: 'hover', target: this.target(uid) });
  }

  async fillByUid(uid: string, value: string): Promise<void> {
    await this.act({ action: 'fill', target: this.target(uid), value });
  }

  async fillFormByUid(elements: Array<{ uid: string; value: string }>): Promise<void> {
    for (const { uid, value } of elements) {
      await this.fillByUid(uid, value);
    }
  }

  async dragByUidToUid(fromUid: string, toUid: string): Promise<void> {
    await this.act({ action: 'drag', target: this.target(fromUid), to: this.target(toUid) });
  }

  async uploadFileByUid(_uid: string, _filePath: string): Promise<void> {
    unsupported('File upload');
  }

  // ==========================================================================
  // Screenshot
  // ==========================================================================

  async takeScreenshotPage(): Promise<string> {
    return await this.bridge.request<string>('screenshot', { tabId: this.requireTab() });
  }

  async takeScreenshotByUid(uid: string): Promise<string> {
    return await this.bridge.request<string>('screenshot', {
      tabId: this.requireTab(),
      target: this.target(uid),
    });
  }

  // ==========================================================================
  // Unsupported through the extension
  // ==========================================================================

  async acceptDialog(_promptText?: string): Promise<void> {
    unsupported('Dialog handling');
  }

  async dismissDialog(): Promise<void> {
    unsupported('Dialog handling');
  }

  async setViewportSize(_width: number, _height: number): Promise<void> {
    unsupported('Viewport resizing');
  }

  getDriver(): never {
    return unsupported('Raw WebDriver access');
  }

  // ==========================================================================
  // Info
  // ==========================================================================

  getOptions(): FirefoxLaunchOptions {
    return this.options;
  }

  getLogFilePath(): string | undefined {
    return undefined;
  }

  getZenVersion(): string | null {
    return this.zenVersion;
  }

  getGeckoVersion(): string | null {
    return this.geckoVersion;
  }

  getFirefoxVersion(): string | null {
    return this.geckoVersion;
  }

  getAndClearProfileWarning(): string | null {
    return null;
  }
}
