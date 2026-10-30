/**
 * Unit tests for PageManagement and isCommonScheme
 *
 * Navigation uses BiDi browsingContext.navigate for all URLs.
 * Common schemes (http/https/data/blob/file) use wait:"interactive".
 * Uncommon schemes (moz-extension:, about:, etc.) use wait:"none"
 */

import { describe, it, expect, vi } from 'vitest';
import { isCommonScheme, PageManagement } from '@/firefox/pages.js';

const HTTPS_URL = 'https://example.com/test.html';
const HTTP_URL = 'http://example.com/test.html';
const FILE_URL = 'file:///some/path/test.html';
const MOZ_EXT_URL = 'moz-extension://a1b2c3d4-e5f6-7890-abcd-ef1234567890/popup.html';
const BLOB_URL = 'blob:https://example.org/40a5fb5a-d56d-4a33-b4e2-0acf6a8e5f64';
const DATA_URL = 'data:text/plain;base64,SGVsbG8sIFdvcmxkIQ==';

describe('isCommonScheme', () => {
  it('returns true for common URL schemes', () => {
    expect(isCommonScheme(HTTPS_URL)).toBe(true);
    expect(isCommonScheme(HTTP_URL)).toBe(true);
    expect(isCommonScheme(FILE_URL)).toBe(true);
    expect(isCommonScheme(DATA_URL)).toBe(true);
    expect(isCommonScheme(BLOB_URL)).toBe(true);
  });

  it('returns false for moz-extension:// URLs', () => {
    expect(isCommonScheme(MOZ_EXT_URL)).toBe(false);
  });

  it('returns false for about: URLs', () => {
    expect(isCommonScheme('about:blank')).toBe(false);
  });

  it('returns false for malformed URLs', () => {
    expect(isCommonScheme('not-a-url')).toBe(false);
  });
});

// -- PageManagement -----------------------------------------------------------

describe('PageManagement', () => {
  function createMocks() {
    // Any driver method call should fail — navigate must use BiDi, not driver
    const driver = new Proxy(
      {},
      {
        get: () => {
          throw new Error('Unexpected driver call — navigation must use BiDi');
        },
      }
    );
    const getCurrentContextId = vi.fn().mockReturnValue('ctx-1');
    const setCurrentContextId = vi.fn();
    const sendBiDiCommand = vi.fn().mockResolvedValue({});

    const pages = new PageManagement(
      driver,
      getCurrentContextId,
      setCurrentContextId,
      sendBiDiCommand
    );
    return { pages, sendBiDiCommand };
  }

  describe('navigate', () => {
    it('uses BiDi with wait:interactive for common URL schemes', async () => {
      const { pages, sendBiDiCommand } = createMocks();

      await pages.navigate(HTTPS_URL);
      expect(sendBiDiCommand).toHaveBeenCalledWith('browsingContext.navigate', {
        context: 'ctx-1',
        url: HTTPS_URL,
        wait: 'interactive',
      });

      await pages.navigate(HTTP_URL);
      expect(sendBiDiCommand).toHaveBeenCalledWith('browsingContext.navigate', {
        context: 'ctx-1',
        url: HTTP_URL,
        wait: 'interactive',
      });

      await pages.navigate(DATA_URL);
      expect(sendBiDiCommand).toHaveBeenCalledWith('browsingContext.navigate', {
        context: 'ctx-1',
        url: DATA_URL,
        wait: 'interactive',
      });

      await pages.navigate(FILE_URL);
      expect(sendBiDiCommand).toHaveBeenCalledWith('browsingContext.navigate', {
        context: 'ctx-1',
        url: FILE_URL,
        wait: 'interactive',
      });

      await pages.navigate(BLOB_URL);
      expect(sendBiDiCommand).toHaveBeenCalledWith('browsingContext.navigate', {
        context: 'ctx-1',
        url: BLOB_URL,
        wait: 'interactive',
      });
    });

    it('uses BiDi with wait:none for uncommon URL schemes', async () => {
      const { pages, sendBiDiCommand } = createMocks();

      await pages.navigate(MOZ_EXT_URL);
      expect(sendBiDiCommand).toHaveBeenCalledWith('browsingContext.navigate', {
        context: 'ctx-1',
        url: MOZ_EXT_URL,
        wait: 'none',
      });

      await pages.navigate('about:blank');
      expect(sendBiDiCommand).toHaveBeenCalledWith('browsingContext.navigate', {
        context: 'ctx-1',
        url: 'about:blank',
        wait: 'none',
      });

      await pages.navigate('not-a-url');
      expect(sendBiDiCommand).toHaveBeenCalledWith('browsingContext.navigate', {
        context: 'ctx-1',
        url: 'not-a-url',
        wait: 'none',
      });
    });
  });

  describe('createNewPage', () => {
    it('uses BiDi navigate', async () => {
      // createNewPage needs real driver methods for switchTo/handles
      const switchToMock = vi
        .fn()
        .mockReturnValue({ newWindow: vi.fn().mockResolvedValue(undefined) });
      const getAllWindowHandlesMock = vi.fn().mockResolvedValue(['handle-1', 'handle-2']);

      const driver = {
        switchTo: switchToMock,
        getWindowHandle: vi.fn().mockResolvedValue('handle-2'),
        getAllWindowHandles: getAllWindowHandlesMock,
      } as any;

      const getCurrentContextId = vi.fn().mockReturnValue('handle-2');
      const setCurrentContextId = vi.fn();
      const sendBiDiCommand = vi.fn().mockResolvedValue({});

      const pages = new PageManagement(
        driver,
        getCurrentContextId,
        setCurrentContextId,
        sendBiDiCommand
      );

      // wait: interactive
      await pages.createNewPage(HTTPS_URL);
      expect(sendBiDiCommand).toHaveBeenCalledWith('browsingContext.navigate', {
        context: 'handle-2',
        url: HTTPS_URL,
        wait: 'interactive',
      });

      // wait: none
      await pages.createNewPage(MOZ_EXT_URL);
      expect(sendBiDiCommand).toHaveBeenCalledWith('browsingContext.navigate', {
        context: 'handle-2',
        url: MOZ_EXT_URL,
        wait: 'none',
      });
    });

    it('returns the index of the created tab even when it is not the last one', async () => {
      const driver = {
        switchTo: () => ({ newWindow: vi.fn().mockResolvedValue(undefined) }),
        getWindowHandle: vi.fn().mockResolvedValue('new'),
        getAllWindowHandles: vi.fn().mockResolvedValue(['first', 'new', 'last']),
      } as any;
      const setCurrentContextId = vi.fn();
      const pages = new PageManagement(
        driver,
        vi.fn().mockReturnValue('new'),
        setCurrentContextId,
        vi.fn().mockResolvedValue({})
      );

      expect(await pages.createNewPage(HTTPS_URL)).toBe(1);
      expect(setCurrentContextId).toHaveBeenCalledWith('new');
    });
  });

  describe('refreshTabs', () => {
    function createTabMocks() {
      const switchTo = vi.fn();
      const driver = {
        switchTo,
        getAllWindowHandles: vi.fn().mockResolvedValue(['a', 'b', 'lazy', 'blank']),
        getWindowHandle: vi.fn().mockResolvedValue('b'),
      } as any;
      const sendBiDiCommand = vi.fn(async (method: string, params: Record<string, any>) => {
        if (method === 'browsingContext.getTree') {
          return {
            contexts: [
              { context: 'a', url: 'https://a.example/' },
              { context: 'b', url: 'https://b.example/' },
              { context: 'blank', url: 'about:blank' },
            ],
          };
        }
        if (params.target.context === 'b') {
          throw new Error('script unavailable');
        }
        return { result: { type: 'string', value: 'Title A' } };
      });
      const pages = new PageManagement(driver, vi.fn(), vi.fn(), sendBiDiCommand);
      return { pages, switchTo, sendBiDiCommand };
    }

    it('lists tabs without switching to any of them', async () => {
      const { pages, switchTo } = createTabMocks();

      await pages.refreshTabs();

      expect(switchTo).not.toHaveBeenCalled();
      expect(pages.getSelectedTabIdx()).toBe(1);
      expect(pages.getTabs().map((tab) => tab.url)).toEqual([
        'https://a.example/',
        'https://b.example/',
        'about:blank',
        'about:blank',
      ]);
    });

    it('does not run scripts in unloaded or blank tabs and tolerates script failures', async () => {
      const { pages, sendBiDiCommand } = createTabMocks();

      await pages.refreshTabs();

      const evaluated = sendBiDiCommand.mock.calls
        .filter(([method]) => method === 'script.evaluate')
        .map(([, params]) => params.target.context);
      expect(evaluated).toEqual(['a', 'b']);
      expect(pages.getTabs().map((tab) => tab.title)).toEqual([
        'Title A',
        'Untitled',
        'Untitled',
        'Untitled',
      ]);
    });
  });

  describe('selectVisibleTab', () => {
    function createVisibilityMocks(states: Record<string, string | Error>) {
      const handles = Object.keys(states);
      const window = vi.fn().mockResolvedValue(undefined);
      const driver = {
        switchTo: () => ({ window }),
        getAllWindowHandles: vi.fn().mockResolvedValue(handles),
        getWindowHandle: vi.fn().mockResolvedValue(handles[0]),
      } as any;
      const setCurrentContextId = vi.fn();
      const sendBiDiCommand = vi.fn(async (method: string, params: Record<string, any>) => {
        if (method === 'browsingContext.getTree') {
          return {
            contexts: handles.map((context) => ({
              context,
              url: context === 'blank' ? 'about:blank' : `https://${context}.example/`,
            })),
          };
        }
        if (params.expression === 'document.title') {
          return { result: { value: params.target.context } };
        }
        const state = states[params.target.context];
        if (state instanceof Error) {
          throw state;
        }
        return { result: { type: 'string', value: state } };
      });
      const pages = new PageManagement(driver, vi.fn(), setCurrentContextId, sendBiDiCommand);
      return { pages, window, setCurrentContextId, sendBiDiCommand };
    }

    it('selects the focused tab over a merely visible one', async () => {
      const { pages, window, setCurrentContextId } = createVisibilityMocks({
        a: 'hidden:false',
        b: 'visible:false',
        c: 'visible:true',
      });

      expect(await pages.selectVisibleTab()).toBe(2);
      expect(window).toHaveBeenCalledTimes(1);
      expect(window).toHaveBeenCalledWith('c');
      expect(setCurrentContextId).toHaveBeenCalledWith('c');
    });

    it('selects a visible tab when Zen does not have focus', async () => {
      const { pages } = createVisibilityMocks({ a: 'hidden:false', b: 'visible:false' });

      expect(await pages.selectVisibleTab()).toBe(1);
    });

    it('returns -1 without switching when nothing is visible', async () => {
      const { pages, window } = createVisibilityMocks({
        a: 'hidden:false',
        b: new Error('no script access'),
      });

      expect(await pages.selectVisibleTab()).toBe(-1);
      expect(window).not.toHaveBeenCalled();
    });

    it('does not run scripts in blank tabs', async () => {
      const { pages, sendBiDiCommand } = createVisibilityMocks({
        blank: 'visible:true',
        a: 'hidden:false',
      });

      await pages.selectVisibleTab();

      const contexts = sendBiDiCommand.mock.calls
        .filter(([method]) => method === 'script.evaluate')
        .map(([, params]) => params.target.context);
      expect(contexts).not.toContain('blank');
    });
  });

  describe('closeTab', () => {
    function createCloseMocks(current: string) {
      const window = vi.fn().mockResolvedValue(undefined);
      const driver = {
        switchTo: () => ({ window }),
        getAllWindowHandles: vi
          .fn()
          .mockResolvedValueOnce(['a', 'b', 'c'])
          .mockResolvedValueOnce(['a', 'c']),
      } as any;
      const setCurrentContextId = vi.fn();
      const sendBiDiCommand = vi.fn().mockResolvedValue({});
      const pages = new PageManagement(
        driver,
        vi.fn().mockReturnValue(current),
        setCurrentContextId,
        sendBiDiCommand
      );
      return { pages, window, setCurrentContextId, sendBiDiCommand };
    }

    it('closes a background tab without switching', async () => {
      const { pages, window, sendBiDiCommand } = createCloseMocks('c');

      await pages.closeTab(1);

      expect(sendBiDiCommand).toHaveBeenCalledWith('browsingContext.close', { context: 'b' });
      expect(window).not.toHaveBeenCalled();
    });

    it('moves to the neighbouring tab when the current tab is closed', async () => {
      const { pages, window, setCurrentContextId } = createCloseMocks('b');

      await pages.closeTab(1);

      expect(window).toHaveBeenCalledWith('a');
      expect(setCurrentContextId).toHaveBeenCalledWith('a');
    });
  });
});
