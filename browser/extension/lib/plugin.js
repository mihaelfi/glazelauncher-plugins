// The extension as a GlazeLauncher plugin (the launcher's docs/plugins.md): it speaks JSON-RPC over the native messaging
// port, which GlazeBrowserHost.exe relays to the plugin pipe. Browser APIs come in through `api`, so this runs under node:test.
import { hoverRefusal, webHost } from './settings.js';

export const PROTOCOL_VERSION = 1;
export const PLUGIN_ID = 'browser';
export const SEARCH_ID = 'tabs';
export const PUSH_DELAY_MS = 100;
/** The launcher asks for a picture 60–150 ms after a row is selected; hover capture waits until it stayed this long. */
export const HOVER_DWELL_MS = 500;
export const HOVER_ASKED_AFTER_MS = 150;
/** Time for the page to draw after it's switched to, before its picture is taken. */
export const HOVER_DRAW_MS = 150;
export const ERRORS = { invalidParams: -32602, methodNotFound: -32601, actionFailed: -32001, itemGone: -32002, cancelled: -32800 };

const TAB_GLYPH = '\uE774';

/** "Edge" or "Chrome" (or another Chromium browser's name), from the user agent. */
export function browserName(userAgent = '', brands = []) {
  if (brands.some((b) => /edge/i.test(b.brand)) || /\bEdg\//.test(userAgent)) return 'Edge';
  if (brands.some((b) => /opera/i.test(b.brand)) || /\bOPR\//.test(userAgent)) return 'Opera';
  if (brands.some((b) => /brave/i.test(b.brand))) return 'Brave';
  return 'Chrome';
}

/** The `initialize` params. */
export function declaration({ browser, label, version, browserPid, browserExe }) {
  const plugin = { id: PLUGIN_ID, name: 'Browser extension', version, instance: label || browser };
  if (browserPid) plugin.pid = browserPid;
  plugin.icon = browserExe ? { path: browserExe } : { glyph: TAB_GLYPH };
  return {
    protocolVersion: PROTOCOL_VERSION,
    plugin,
    // The launcher's own tab rows for this browser are left out while it's connected: these have every tab's URL.
    supersedes: ['browserTabs'],
    // The tabs join the launcher's own Tabs scope (^) and Browser tabs section; launchers without `scope` show their own chip.
    searches: [{ id: SEARCH_ID, title: 'Open tabs', chip: 'Open tabs', mode: 'push', scope: 'tabs', types: ['tab'], sectionSize: 3 }],
    types: [
      {
        id: 'tab',
        extends: 'url',
        default: 'switch',
        actions: [
          { id: 'switch', title: 'Switch to tab', glyph: '\uE8A7', focusWindow: true, glance: 'Switch to tab' },
          { id: 'close', title: 'Close tab', glyph: '\uE711', shortcut: 'Ctrl+W', closesLauncher: false, countsAsUse: false },
        ],
        builtins: ['url.copy'],
      },
    ],
  };
}

/** A URL as the launcher shows it: without the scheme and a trailing slash. */
export function shortUrl(url) {
  return String(url ?? '').replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/$/, '');
}

/**
 * The push list: every tab of every normal window, most recently used first. `windows` are chrome.windows.getAll({populate})
 * results; `shots` a ShotCache; `context` { browser, browserPid }.
 */
export function items(windows, shots, context) {
  const tabs = [];
  for (const window of windows) {
    if (window.type && window.type !== 'normal') continue;
    if (window.incognito) continue;
    const front = window.tabs?.find((t) => t.active);
    // The window by its process and the active tab's title, as the launcher saw it when it opened.
    const ref = {};
    if (context.browserPid) ref.pid = context.browserPid;
    const frontTitle = front?.title?.trim();
    if (frontTitle) ref.titleContains = frontTitle.slice(0, 120);
    for (const tab of window.tabs ?? []) tabs.push({ tab, ref });
  }
  tabs.sort((a, b) => (b.tab.lastAccessed ?? 0) - (a.tab.lastAccessed ?? 0));
  return tabs.map(({ tab, ref }) => item(tab, ref, shots, context));
}

function item(tab, ref, shots, context) {
  const url = tab.url || tab.pendingUrl || '';
  const short = shortUrl(url);
  const title = (tab.title || short || 'New tab').trim();
  const lead = `${context.browser} tab${tab.active ? ' (active)' : ''}`;
  const result = {
    id: String(tab.id),
    type: 'tab',
    title,
    subtitle: short ? `${lead} · ${short}` : lead,
    icon: { glyph: TAB_GLYPH },
    data: { tab: tab.id, window: tab.windowId },
  };
  if (short) result.keywords = [short];
  // Only web pages get the url built-ins (Copy URL); the launcher refuses other schemes.
  if (webHost(url)) result.url = url;
  if (Object.keys(ref).length) result.window = ref;
  if (tab.audible) result.badge = '\u{1F50A}';
  const shot = shots.peek(tab.id);
  const usable = shot && shot.url === url;
  result.preview = { capturedAt: usable ? shot.capturedAt : null, front: !!tab.active };
  return result;
}

export class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * The plugin over one native messaging port. `api` is the browser seam:
 *   windows(): Promise<window[]> (populated), tab(id): Promise<tab|null>, activate(tabId), close(tabId),
 *   capture(windowId): Promise<dataUrl> (a Capturer), settings(): normalized settings, browser, version
 * `post(message)` sends to the port. `shots` is the ShotCache; `clock` { now, sleep, setTimeout, clearTimeout }.
 */
export class BrowserPlugin {
  constructor({ api, post, shots, clock, log = () => {} }) {
    Object.assign(this, { api, post, shots, clock, log });
    this.nextId = 1;
    this.pending = new Map();
    this.cancelled = new Set();
    this.ready = false;
    this.enabled = true;
    this.bridge = null;
    this.pushTimer = undefined;
  }

  get active() {
    return this.ready && this.enabled;
  }

  /** A message from the port: the relay's own notices, or the launcher's JSON-RPC. */
  async receive(message) {
    if (!message || typeof message !== 'object') return;
    const { method, id } = message;
    if (method === '$/bridge/connected') return this.connected(message.params ?? {});
    if (method === '$/bridge/disconnected') return this.disconnected();
    if (typeof method === 'string') {
      if (id === undefined || id === null) return this.notification(method, message.params ?? {});
      return this.request(id, method, message.params ?? {});
    }
    if (id !== undefined && this.pending.has(id)) {
      const { resolve, reject } = this.pending.get(id);
      this.pending.delete(id);
      if (message.error) reject(new RpcError(message.error.code, message.error.message));
      else resolve(message.result ?? {});
    }
  }

  async connected(params) {
    this.bridge = { browserPid: params.browserPid, browserExe: params.browserExe };
    this.ready = false;
    const settings = this.api.settings();
    try {
      const result = await this.call('initialize', declaration({
        browser: this.api.browser,
        label: settings.label ? `${this.api.browser} · ${settings.label}` : '',
        version: this.api.version,
        browserPid: params.browserPid,
        browserExe: params.browserExe,
      }));
      this.ready = true;
      this.enabled = result.enabled !== false;
      if (Array.isArray(result.warnings) && result.warnings.length) this.log(`launcher warnings: ${result.warnings.join('; ')}`);
      this.log(`connected to the launcher${this.enabled ? '' : ' (switched off there)'}`);
      if (this.enabled) await this.push();
    } catch (error) {
      this.log(`initialize failed: ${error.message}`);
    }
  }

  disconnected() {
    this.ready = false;
    for (const { reject } of this.pending.values()) reject(new RpcError(ERRORS.cancelled, 'disconnected'));
    this.pending.clear();
  }

  call(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ id, method, params });
    });
  }

  notify(method, params) {
    this.send({ method, params });
  }

  send(message) {
    try {
      this.post({ jsonrpc: '2.0', ...message });
    } catch (error) {
      this.log(`send failed: ${error.message}`);
    }
  }

  notification(method, params) {
    switch (method) {
      case 'setEnabled':
        this.enabled = params.enabled !== false;
        if (this.enabled) this.schedulePush();
        return;
      case 'refresh':
        return this.schedulePush();
      case '$/cancelRequest':
        this.cancelled.add(params.id);
        return;
      case 'exit':
        this.ready = false;
        return;
    }
  }

  async request(id, method, params) {
    try {
      let result;
      if (method === 'invoke') result = await this.invoke(params);
      else if (method === 'preview') result = await this.preview(params, () => this.cancelled.has(id));
      else if (method === 'shutdown') result = {};
      else throw new RpcError(ERRORS.methodNotFound, `Unknown method ${method}`);
      this.send({ id, result: result ?? {} });
    } catch (error) {
      const code = error instanceof RpcError ? error.code : ERRORS.actionFailed;
      this.send({ id, error: { code, message: error.message } });
    } finally {
      this.cancelled.delete(id);
    }
  }

  /** Something about the tabs changed: push the list soon (changes come in bursts). */
  schedulePush() {
    if (!this.active || this.pushTimer !== undefined) return;
    this.pushTimer = this.clock.setTimeout(() => {
      this.pushTimer = undefined;
      this.push();
    }, PUSH_DELAY_MS);
  }

  async push() {
    if (!this.active) return;
    const windows = await this.api.windows();
    // Pictures of tabs that are gone are dropped with them.
    const open = new Set(windows.flatMap((w) => (w.tabs ?? []).map((t) => t.id)));
    this.shots.retain((id) => open.has(id));
    this.notify('results/set', {
      search: SEARCH_ID,
      items: items(windows, this.shots, { browser: this.api.browser, browserPid: this.bridge?.browserPid }),
    });
  }

  async tabFor(item) {
    const tabId = Number(item?.data?.tab ?? item?.id);
    const tab = Number.isFinite(tabId) ? await this.api.tab(tabId) : null;
    if (!tab) throw new RpcError(ERRORS.itemGone, 'The tab was closed');
    return tab;
  }

  async invoke({ action, item }) {
    const tab = await this.tabFor(item);
    if (action === 'switch') {
      // The launcher then focuses the tab's window through GlazeWM (focusWindow), switching workspace.
      await this.api.activate(tab.id);
      return {};
    }
    if (action === 'close') {
      await this.api.close(tab.id);
      this.shots.delete(tab.id);
      this.schedulePush();
      return {};
    }
    throw new RpcError(ERRORS.invalidParams, `Unknown action ${action}`);
  }

  /**
   * The picture of a tab: from the cache, or (hover capture, when on) taken now by switching to the tab for a moment
   * and back, once the row has stayed selected for {@link HOVER_DWELL_MS}. `cancelled()` turns true when the launcher
   * stops waiting (the selection moved).
   */
  async preview({ item, windowVisible }, cancelled = () => false) {
    const tab = await this.tabFor(item);
    const cached = this.shots.get(tab.id);
    if (cached && cached.url === tab.url) return { image: cached.image, capturedAt: cached.capturedAt };
    const settings = this.api.settings();
    const refusal = hoverRefusal(tab, settings, windowVisible === true);
    if (refusal) return { image: null };
    await this.clock.sleep(HOVER_DWELL_MS - HOVER_ASKED_AFTER_MS);
    if (cancelled()) throw new RpcError(ERRORS.cancelled, 'cancelled');
    const shot = await this.hoverCapture(tab, cancelled);
    return shot ? { image: shot.image, capturedAt: shot.capturedAt } : { image: null };
  }

  /** Switches to `tab`, takes its picture and switches back to the tab that was in front, whatever happens. */
  async hoverCapture(tab, cancelled) {
    const windows = await this.api.windows();
    const window = windows.find((w) => w.id === tab.windowId);
    const front = window?.tabs?.find((t) => t.active);
    const now = await this.api.tab(tab.id);
    // Things may have changed during the wait.
    if (!front || !now || now.active || now.url !== tab.url || hoverRefusal(now, this.api.settings(), true)) return null;
    if (cancelled()) return null;
    let image = null;
    await this.api.activate(tab.id);
    try {
      await this.clock.sleep(HOVER_DRAW_MS);
      image = await this.api.capture(tab.windowId);
    } catch (error) {
      this.log(`hover capture failed: ${error.message}`);
    } finally {
      try {
        await this.api.activate(front.id);
      } catch (error) {
        this.log(`could not switch back: ${error.message}`);
      }
    }
    if (!image) return null;
    const shot = { image, capturedAt: this.clock.now(), url: tab.url };
    this.shots.set(tab.id, shot);
    this.schedulePush();
    return shot;
  }
}
