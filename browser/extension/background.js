// The service worker: connects the plugin (lib/plugin.js) and the picture taking (lib/capture.js) to the browser.
import { BrowserPlugin, browserName } from './lib/plugin.js';
import { Capturer, ShotCache, ViewWatcher, toBase64 } from './lib/capture.js';
import { normalize } from './lib/settings.js';

export const HOST_NAME = 'com.glazelauncher.browser';
const PICTURE_WIDTH = 480;
const PICTURE_QUALITY = 0.72;

const clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle),
};

let settings = normalize({});
// This browser profile's opaque key for the launcher (`identity`): random, made once, kept in this profile's own extension
// storage (every profile has its own). It says nothing about the profile, only that two tabs are in the same one.
let profileKey = '';
const ready = chrome.storage.local.get(null).then(async (stored) => {
  settings = normalize(stored);
  profileKey = typeof stored.profileKey === 'string' && stored.profileKey ? stored.profileKey : '';
  if (!profileKey) {
    profileKey = 'p-' + crypto.randomUUID();
    await chrome.storage.local.set({ profileKey });
  }
});
chrome.storage.onChanged.addListener((_, area) => {
  if (area !== 'local') return;
  chrome.storage.local.get(null).then((stored) => {
    settings = normalize(stored);
    if (!settings.capture) shots.clear();
    plugin.schedulePush();
  });
});

const log = (message) => console.info(`[GlazeLauncher] ${message}`);

/** A captured data URL, shrunk to at most PICTURE_WIDTH pixels wide as a JPEG data URL. */
async function shrink(dataUrl) {
  const blob = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, PICTURE_WIDTH / bitmap.width);
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const small = await canvas.convertToBlob({ type: 'image/jpeg', quality: PICTURE_QUALITY });
    return 'data:image/jpeg;base64,' + toBase64(new Uint8Array(await small.arrayBuffer()));
  } finally {
    bitmap.close();
  }
}

const shots = new ShotCache();
const capturer = new Capturer({
  captureVisibleTab: (windowId) => chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 85 }),
  shrink,
  clock,
});

let port = null;
const plugin = new BrowserPlugin({
  api: {
    browser: browserName(navigator.userAgent, navigator.userAgentData?.brands ?? []),
    version: chrome.runtime.getManifest().version,
    settings: () => settings,
    profileKey: () => profileKey,
    windows: () => chrome.windows.getAll({ populate: true, windowTypes: ['normal'] }),
    tab: (id) => chrome.tabs.get(id).catch(() => null),
    activate: (id) => chrome.tabs.update(id, { active: true }),
    close: (id) => chrome.tabs.remove(id),
    capture: (windowId) => capturer.capture(windowId),
  },
  post: (message) => port?.postMessage(message),
  shots,
  clock,
  log,
});

const watcher = new ViewWatcher({
  current: async () => {
    const window = await chrome.windows.getLastFocused({ populate: true }).catch(() => null);
    if (!window?.focused || window.type !== 'normal' || window.incognito) return null;
    return window.tabs?.find((t) => t.active) ?? null;
  },
  settings: () => settings,
  capturer,
  cache: shots,
  clock,
  onCaptured: () => plugin.schedulePush(),
  log,
});

// ---- the native port (GlazeBrowserHost.exe relays it to the launcher) ----

let retryMs = 1000;
let retryTimer;

function connect() {
  if (port) return;
  clearTimeout(retryTimer);
  try {
    port = chrome.runtime.connectNative(HOST_NAME);
  } catch (error) {
    log(`can't start the host: ${error.message}`);
    return scheduleReconnect();
  }
  port.onMessage.addListener((message) => {
    retryMs = 1000;
    plugin.receive(message);
  });
  port.onDisconnect.addListener(() => {
    const reason = chrome.runtime.lastError?.message;
    if (reason) log(`host disconnected: ${reason}`);
    port = null;
    plugin.disconnected();
    scheduleReconnect();
  });
}

function scheduleReconnect() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(connect, retryMs);
  retryMs = Math.min(retryMs * 2, 30_000);
}

// The toolbar button has no popup: it opens the options.
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

// A worker that the browser stopped wakes up for the alarm and reconnects.
chrome.alarms.create('glazelauncher-keepalive', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(() => connect());

// ---- tab events ----

const changed = () => plugin.schedulePush();
chrome.tabs.onCreated.addListener(changed);
chrome.tabs.onRemoved.addListener((tabId) => {
  shots.delete(tabId);
  changed();
});
chrome.tabs.onMoved.addListener(changed);
chrome.tabs.onAttached.addListener(changed);
chrome.tabs.onDetached.addListener(changed);
chrome.tabs.onReplaced.addListener((added, removed) => {
  shots.delete(removed);
  changed();
});
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  // A picture of another page would be wrong for this one.
  if (info.url !== undefined) shots.delete(tabId);
  if (info.title !== undefined || info.url !== undefined || info.audible !== undefined || info.discarded !== undefined
    || info.status === 'complete') changed();
  if (info.status === 'complete' && tab.active) watcher.poke();
});
chrome.tabs.onActivated.addListener(({ tabId }) => {
  changed();
  watcher.poke();
  chrome.tabs.get(tabId).then((tab) => plugin.activated(tab), () => {});
});
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    plugin.blurred();
    return watcher.stop();
  }
  changed();
  watcher.poke();
  // Coming back to a browser window brings its tab in front to the front again.
  chrome.tabs.query({ active: true, windowId }).then(([tab]) => plugin.activated(tab), () => {});
});
chrome.windows.onRemoved.addListener(changed);

ready.then(() => {
  connect();
  watcher.poke();
});
