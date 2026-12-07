/* Bridge between the zen-devtools MCP server (WebSocket on localhost) and the browser tabs. */

const PORTS = [28282, 28283, 28284, 28285, 28286];
const RECONNECT_MS = 2000;
const LOAD_TIMEOUT_MS = 30000;
const ACCESS_KEY = 'claudeAccess';
const OPENED_KEY = 'claudeOpened';

const revoked = new Set();
const opened = new Set();
const sockets = new Map();

const REVOKED_ERROR =
  'ACCESS_REVOKED: the user removed Claude access to this tab with the toolbar button. Do not try to work around it; ask the user if needed.';

// ---------------------------------------------------------------------------
// Per-tab access
// ---------------------------------------------------------------------------

function isAllowed(tabId) {
  return !revoked.has(tabId);
}

function connectionNote() {
  const count = [...sockets.values()].filter((s) => s.readyState === WebSocket.OPEN).length;
  if (count === 0) {
    return 'no Claude session connected';
  }
  return count === 1 ? '1 Claude session connected' : `${count} Claude sessions connected`;
}

async function paint(tabId) {
  const allowed = isAllowed(tabId);
  try {
    await browser.browserAction.setIcon({
      tabId,
      path: allowed ? 'icons/on.svg' : 'icons/off.svg',
    });
    await browser.browserAction.setTitle({
      tabId,
      title: allowed
        ? `Claude can see this tab (click to remove access) - ${connectionNote()}`
        : `Claude has no access to this tab (click to give access) - ${connectionNote()}`,
    });
  } catch {
    // Tab closed in the meantime
  }
}

async function paintAll() {
  const tabs = await browser.tabs.query({});
  await Promise.all(tabs.map((tab) => paint(tab.id)));
}

async function setAccess(tabId, allowed) {
  if (allowed) {
    revoked.delete(tabId);
    await browser.sessions.removeTabValue(tabId, ACCESS_KEY).catch(() => {});
  } else {
    revoked.add(tabId);
    await browser.sessions.setTabValue(tabId, ACCESS_KEY, false).catch(() => {});
  }
  await paint(tabId);
}

async function toggle(tab) {
  if (tab && tab.id !== undefined) {
    await setAccess(tab.id, !isAllowed(tab.id));
  }
}

async function restoreTab(tab) {
  const [access, wasOpened] = await Promise.all([
    browser.sessions.getTabValue(tab.id, ACCESS_KEY).catch(() => undefined),
    browser.sessions.getTabValue(tab.id, OPENED_KEY).catch(() => undefined),
  ]);
  if (access === false) {
    revoked.add(tab.id);
  }
  if (wasOpened === true) {
    opened.add(tab.id);
  }
}

browser.browserAction.onClicked.addListener((tab) => toggle(tab));

browser.commands.onCommand.addListener(async (command) => {
  if (command === 'toggle-access') {
    const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    await toggle(tab);
  }
});

browser.tabs.onCreated.addListener(async (tab) => {
  await restoreTab(tab);
  await paint(tab.id);
});

browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading' || changeInfo.url) {
    paint(tabId);
  }
});

browser.tabs.onRemoved.addListener((tabId) => {
  revoked.delete(tabId);
  opened.delete(tabId);
});

// ---------------------------------------------------------------------------
// Tab helpers
// ---------------------------------------------------------------------------

async function getAllowedTab(tabId) {
  const tab = await browser.tabs.get(tabId).catch(() => null);
  if (!tab) {
    throw new Error(`Tab ${tabId} no longer exists`);
  }
  if (!isAllowed(tabId)) {
    throw new Error(REVOKED_ERROR);
  }
  return tab;
}

async function getLoadedTab(tabId) {
  const tab = await getAllowedTab(tabId);
  if (tab.discarded) {
    throw new Error(
      'This tab is not loaded yet (Zen unloads background tabs). Open its URL with new_page instead.'
    );
  }
  return tab;
}

function describe(tab) {
  if (!isAllowed(tab.id)) {
    return {
      id: tab.id,
      windowId: tab.windowId,
      index: tab.index,
      active: tab.active,
      hidden: !!tab.hidden,
      revoked: true,
    };
  }
  return {
    id: tab.id,
    windowId: tab.windowId,
    index: tab.index,
    active: tab.active,
    hidden: !!tab.hidden,
    discarded: !!tab.discarded,
    status: tab.status,
    title: tab.title || '',
    url: tab.url || '',
    openedByClaude: opened.has(tab.id),
  };
}

function waitForLoad(tabId, startNavigation) {
  return new Promise((resolve, reject) => {
    let sawLoading = false;
    let done = false;

    const finish = (error) => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      clearTimeout(idleTimer);
      browser.tabs.onUpdated.removeListener(listener);
      browser.tabs.onRemoved.removeListener(onRemoved);
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };

    const listener = (id, changeInfo) => {
      if (id !== tabId) {
        return;
      }
      if (changeInfo.status === 'loading') {
        sawLoading = true;
      }
      if (changeInfo.status === 'complete' && sawLoading) {
        finish();
      }
    };
    const onRemoved = (id) => {
      if (id === tabId) {
        finish(new Error('Tab was closed while loading'));
      }
    };

    browser.tabs.onUpdated.addListener(listener, { tabId });
    browser.tabs.onRemoved.addListener(onRemoved);

    const timer = setTimeout(finish, LOAD_TIMEOUT_MS);
    // Same-document navigations (hash changes, history.pushState) never fire "loading"
    const idleTimer = setTimeout(async () => {
      if (!sawLoading) {
        const tab = await browser.tabs.get(tabId).catch(() => null);
        if (tab && tab.status === 'complete') {
          finish();
        }
      }
    }, 1500);

    Promise.resolve()
      .then(startNavigation)
      .catch((error) => finish(error));
  });
}

async function runInTab(tabId, code) {
  const wrapped = `(async () => {
    try { return { ok: true, value: await (async () => { ${code} })() }; }
    catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  })();`;
  let results;
  try {
    results = await browser.tabs.executeScript(tabId, { code: wrapped, runAt: 'document_end' });
  } catch (error) {
    throw new Error(
      `Cannot access this page (${error.message}). Internal pages (about:, extensions, addons.mozilla.org) are off limits.`
    );
  }
  const result = results && results[0];
  if (!result) {
    throw new Error('No result from the page');
  }
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.value;
}

async function ensureFile(tabId, globalName, file) {
  const present = await runInTab(tabId, `return typeof ${globalName} !== 'undefined';`);
  if (!present) {
    await browser.tabs.executeScript(tabId, { file, runAt: 'document_end' });
  }
}

// ---------------------------------------------------------------------------
// Commands from the MCP server
// ---------------------------------------------------------------------------

const handlers = {
  async hello() {
    const info = await browser.runtime.getBrowserInfo();
    return {
      extensionVersion: browser.runtime.getManifest().version,
      browserName: info.name,
      browserVersion: info.version,
      buildID: info.buildID,
    };
  },

  async listTabs() {
    const [tabs, focused] = await Promise.all([
      browser.tabs.query({}),
      browser.windows.getLastFocused().catch(() => null),
    ]);
    tabs.sort((a, b) => a.windowId - b.windowId || a.index - b.index);
    return {
      focusedWindowId: focused ? focused.id : null,
      tabs: tabs.map(describe),
    };
  },

  async userTab() {
    const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab) {
      throw new Error('No active tab found: Zen may be minimized');
    }
    if (!isAllowed(tab.id)) {
      throw new Error(REVOKED_ERROR);
    }
    return describe(tab);
  },

  async createTab({ url }) {
    const tab = await browser.tabs.create({ url: 'about:blank', active: false });
    const tabId = tab.id;
    opened.add(tabId);
    await browser.sessions.setTabValue(tabId, OPENED_KEY, true).catch(() => {});
    await paint(tabId);
    await waitForLoad(tabId, () => browser.tabs.update(tabId, { url }));
    return describe(await browser.tabs.get(tabId));
  },

  async closeTab({ tabId }) {
    if (!opened.has(tabId)) {
      throw new Error(
        'Only tabs opened by Claude (new_page) can be closed. Ask the user to close this tab.'
      );
    }
    await browser.tabs.remove(tabId);
    return null;
  },

  async navigate({ tabId, url }) {
    await getAllowedTab(tabId);
    await waitForLoad(tabId, () => browser.tabs.update(tabId, { url }));
    return describe(await browser.tabs.get(tabId));
  },

  async history({ tabId, direction }) {
    await getLoadedTab(tabId);
    await waitForLoad(tabId, () =>
      direction === 'back' ? browser.tabs.goBack(tabId) : browser.tabs.goForward(tabId)
    );
    return describe(await browser.tabs.get(tabId));
  },

  async snapshot({ tabId, snapshotId, options }) {
    await getLoadedTab(tabId);
    await ensureFile(tabId, '__SnapshotInjected', '/snapshot.injected.global.js');
    return await runInTab(
      tabId,
      `return __SnapshotInjected.createSnapshot(${JSON.stringify(snapshotId)}, ${JSON.stringify(options || {})});`
    );
  },

  async act({ tabId, command }) {
    await getLoadedTab(tabId);
    await ensureFile(tabId, 'window.__claudeBridge', '/page-actions.js');
    return await runInTab(tabId, `return window.__claudeBridge.run(${JSON.stringify(command)});`);
  },

  async screenshot({ tabId, target }) {
    await getLoadedTab(tabId);
    const options = { format: 'png' };
    if (target) {
      await ensureFile(tabId, 'window.__claudeBridge', '/page-actions.js');
      options.rect = await runInTab(
        tabId,
        `return window.__claudeBridge.run(${JSON.stringify({ action: 'rect', target })});`
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const dataUrl = await browser.tabs.captureTab(tabId, options);
    return dataUrl.slice(dataUrl.indexOf(',') + 1);
  },
};

// ---------------------------------------------------------------------------
// WebSocket connections
// ---------------------------------------------------------------------------

function connect(port) {
  if (sockets.has(port)) {
    return;
  }
  let socket;
  try {
    socket = new WebSocket(`ws://127.0.0.1:${port}`);
  } catch {
    return;
  }
  sockets.set(port, socket);
  let opened = false;

  socket.onopen = () => {
    opened = true;
    paintAll();
  };

  socket.onmessage = async (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    const { id, method, params } = message;
    const handler = Object.prototype.hasOwnProperty.call(handlers, method) ? handlers[method] : null;
    let reply;
    if (!handler) {
      reply = { id, error: `Unknown method: ${method}` };
    } else {
      try {
        reply = { id, result: await handler(params || {}) };
      } catch (error) {
        reply = { id, error: String((error && error.message) || error) };
      }
    }
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(reply));
    }
  };

  socket.onclose = () => {
    if (sockets.get(port) === socket) {
      sockets.delete(port);
    }
    if (opened) {
      paintAll();
    }
  };
  socket.onerror = () => {};
}

// Zen delays each new WebSocket attempt to a port after failed ones (up to about a
// minute), so a server that starts late would wait that long. A plain HTTP request is
// never delayed: open the WebSocket only once a server answers on the port.
const probing = new Set();

async function probeAndConnect(port) {
  if (probing.has(port)) {
    return;
  }
  probing.add(port);
  try {
    await fetch(`http://127.0.0.1:${port}/`, { cache: 'no-store' });
    connect(port);
  } catch {
    // Nothing listens on this port yet.
  } finally {
    probing.delete(port);
  }
}

function connectAll() {
  for (const port of PORTS) {
    const socket = sockets.get(port);
    if (!socket || socket.readyState === WebSocket.CLOSED) {
      sockets.delete(port);
      probeAndConnect(port);
    }
  }
}

(async () => {
  const tabs = await browser.tabs.query({});
  await Promise.all(tabs.map(restoreTab));
  await paintAll();
  connectAll();
  setInterval(connectAll, RECONNECT_MS);
})();
