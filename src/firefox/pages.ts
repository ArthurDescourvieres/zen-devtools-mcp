/**
 * Page/Tab/Window management
 */

import { WebDriver } from 'selenium-webdriver';
import { log, logDebug } from '../utils/logger.js';

const COMMON_URL_SCHEMES = ['http:', 'https:', 'data:', 'blob:', 'file:'];

/**
 * Check if a URL uses a common scheme that supports load events.
 * Non-common schemes = moz-extension:, about:, ...
 */
export function isCommonScheme(url: string): boolean {
  try {
    return COMMON_URL_SCHEMES.includes(new URL(url).protocol);
  } catch {
    return false;
  }
}

export type BiDiCommandFn = (method: string, params: Record<string, any>) => Promise<any>;

export class PageManagement {
  constructor(
    private driver: WebDriver,
    private getCurrentContextId: () => string | null,
    private setCurrentContextId: (id: string) => void,
    private sendBiDiCommand: BiDiCommandFn
  ) {}

  /**
   * Navigate to URL using BiDi
   */
  async navigate(url: string): Promise<void> {
    const contextId = this.getCurrentContextId();
    if (!contextId) {
      throw new Error(`Cannot navigate: no browsing context ID`);
    }

    // Default wait time is "interactive" (DOMContentLoaded).
    // All uncommon schemes use wait time "none"
    const wait = isCommonScheme(url) ? 'interactive' : 'none';

    // Navigate using direct BiDi
    await this.sendBiDiCommand('browsingContext.navigate', {
      context: contextId,
      url,
      wait,
    });

    logDebug(`BiDi navigate (wait:${wait}) to: ${url}`);
    log(`Navigated to: ${url}`);
  }

  /**
   * Navigate back in history
   */
  async navigateBack(): Promise<void> {
    await this.driver.navigate().back();
  }

  /**
   * Navigate forward in history
   */
  async navigateForward(): Promise<void> {
    await this.driver.navigate().forward();
  }

  /**
   * Set viewport size
   */
  async setViewportSize(width: number, height: number): Promise<void> {
    await this.driver.manage().window().setRect({ width, height });
  }

  /**
   * Accept dialog (alert/confirm/prompt)
   * @param promptText - Optional text to enter in prompt dialog
   */
  async acceptDialog(promptText?: string): Promise<void> {
    try {
      const alert = await this.driver.switchTo().alert();
      if (promptText !== undefined) {
        await alert.sendKeys(promptText);
      }
      await alert.accept();
    } catch (error) {
      throw new Error(
        `Failed to accept dialog: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  /**
   * Dismiss dialog (alert/confirm/prompt)
   */
  async dismissDialog(): Promise<void> {
    try {
      const alert = await this.driver.switchTo().alert();
      await alert.dismiss();
    } catch (error) {
      throw new Error(
        `Failed to dismiss dialog: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  private cachedTabs: Array<{ actor: string; title: string; url: string }> = [];
  private cachedSelectedIdx: number = 0;

  /**
   * Get all tabs (window handles)
   */
  getTabs(): Array<{ actor: string; title: string; url: string }> {
    return this.cachedTabs;
  }

  /**
   * Get selected tab index
   */
  getSelectedTabIdx(): number {
    return this.cachedSelectedIdx;
  }

  /**
   * Refresh tabs metadata - fetches all window handles and their URLs/titles
   */
  async refreshTabs(): Promise<void> {
    try {
      const handles = await this.driver.getAllWindowHandles();
      const currentHandle = await this.driver.getWindowHandle();
      const tree = await this.sendBiDiCommand('browsingContext.getTree', { maxDepth: 0 });
      const urls = new Map<string, string>(
        (tree.contexts ?? []).map((context: { context: string; url: string }) => [
          context.context,
          context.url,
        ])
      );

      const tabs: Array<{ actor: string; title: string; url: string }> = [];
      for (const handle of handles) {
        const url = urls.get(handle) || 'about:blank';
        tabs.push({ actor: handle, title: await this.readTitle(handle, url), url });
      }

      this.cachedTabs = tabs;
      this.cachedSelectedIdx = Math.max(handles.indexOf(currentHandle), 0);
    } catch (error) {
      log(`Error refreshing tabs: ${error instanceof Error ? error.message : String(error)}`);
      // Fallback to single tab
      const currentId = this.getCurrentContextId();
      this.cachedTabs = [
        {
          actor: currentId || '',
          title: 'Current Tab',
          url: '',
        },
      ];
      this.cachedSelectedIdx = 0;
    }
  }

  /**
   * Read a tab title without activating the tab. Blank tabs are skipped so that
   * tabs Zen has not loaded yet stay unloaded.
   */
  private async readTitle(contextId: string, url: string): Promise<string> {
    if (url === 'about:blank') {
      return 'Untitled';
    }
    try {
      const response = await this.sendBiDiCommand('script.evaluate', {
        expression: 'document.title',
        target: { context: contextId },
        awaitPromise: false,
      });
      return response.result?.value || 'Untitled';
    } catch {
      return 'Untitled';
    }
  }

  /**
   * Select the tab the user is looking at, preferring the focused one when several
   * are visible (split view, multiple windows). Blank tabs are skipped like in readTitle.
   * Returns its index, or -1 if no tab is visible.
   */
  async selectVisibleTab(): Promise<number> {
    await this.refreshTabs();

    let visibleIdx = -1;
    for (const [index, tab] of this.cachedTabs.entries()) {
      if (tab.url === 'about:blank') {
        continue;
      }
      const state = await this.readVisibility(tab.actor);
      if (state === 'visible:true') {
        visibleIdx = index;
        break;
      }
      if (state === 'visible:false' && visibleIdx === -1) {
        visibleIdx = index;
      }
    }

    if (visibleIdx !== -1) {
      await this.selectTab(visibleIdx);
    }
    return visibleIdx;
  }

  private async readVisibility(contextId: string): Promise<string | null> {
    try {
      const response = await this.sendBiDiCommand('script.evaluate', {
        expression: 'document.visibilityState + ":" + document.hasFocus()',
        target: { context: contextId },
        awaitPromise: false,
      });
      return response.result?.value ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Select tab by index
   */
  async selectTab(index: number): Promise<void> {
    const handles = await this.driver.getAllWindowHandles();
    if (index >= 0 && index < handles.length) {
      await this.driver.switchTo().window(handles[index]!);
      this.setCurrentContextId(handles[index]!);
      this.cachedSelectedIdx = index;
    }
  }

  /**
   * Create new page (tab)
   */
  async createNewPage(url: string): Promise<number> {
    await this.driver.switchTo().newWindow('tab');
    const handle = await this.driver.getWindowHandle();
    const handles = await this.driver.getAllWindowHandles();
    const newIdx = handles.indexOf(handle);
    this.setCurrentContextId(handle);
    this.cachedSelectedIdx = newIdx;
    await this.navigate(url);
    return newIdx;
  }

  /**
   * Close tab by index
   */
  async closeTab(index: number): Promise<void> {
    const handles = await this.driver.getAllWindowHandles();
    if (index >= 0 && index < handles.length) {
      const target = handles[index]!;
      const wasCurrent = target === this.getCurrentContextId();
      await this.sendBiDiCommand('browsingContext.close', { context: target });
      const remaining = await this.driver.getAllWindowHandles();
      if (wasCurrent && remaining.length > 0) {
        const next = remaining[Math.max(index - 1, 0)]!;
        await this.driver.switchTo().window(next);
        this.setCurrentContextId(next);
      }
    }
  }
}
