import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BrowserPlugin, ERRORS, HOVER_DWELL_MS, browserName, declaration, items, shortUrl } from '../extension/lib/plugin.js';
import { ShotCache } from '../extension/lib/capture.js';
import { normalize } from '../extension/lib/settings.js';
import { FakeClock, flush } from './clock.js';

const win = (id, tabs) => ({ id, type: 'normal', tabs: tabs.map((t) => ({ windowId: id, status: 'complete', ...t })) });

test('the browser is named from the user agent', () => {
  assert.equal(browserName('Mozilla/5.0 Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0'), 'Edge');
  assert.equal(browserName('Mozilla/5.0 Chrome/156.0.0.0 Safari/537.36'), 'Chrome');
  assert.equal(browserName('', [{ brand: 'Microsoft Edge' }]), 'Edge');
});

test('the declaration supersedes the built-in tab rows and names the browser process', () => {
  const d = declaration({ browser: 'Edge', label: 'Edge · Work', version: '0.1.0', browserPid: 42, browserExe: 'C:\\Edge\\msedge.exe' });
  assert.deepEqual(d.supersedes, ['browserTabs']);
  assert.equal(d.searches[0].scope, 'tabs');
  assert.equal(d.plugin.pid, 42);
  assert.equal(d.plugin.instance, 'Edge · Work');
  assert.deepEqual(d.plugin.icon, { path: 'C:\\Edge\\msedge.exe' });
  assert.equal(d.types[0].extends, 'url');
  assert.deepEqual(d.types[0].builtins, ['url.copy']);
  const noBridge = declaration({ browser: 'Chrome', label: '', version: '1' });
  assert.equal(noBridge.plugin.instance, 'Chrome');
  assert.equal('pid' in noBridge.plugin, false);
});

test('every tab is an item, most recently used first, with its window and picture hint', () => {
  const shots = new ShotCache();
  shots.set(2, { image: 'x', capturedAt: 77, url: 'https://b.example/page' });
  shots.set(3, { image: 'y', capturedAt: 88, url: 'https://old.example/' }); // another page since
  const list = items([
    win(1, [
      { id: 1, title: 'Front', url: 'https://a.example/', active: true, lastAccessed: 10 },
      { id: 2, title: 'Back', url: 'https://b.example/page', lastAccessed: 30, audible: true },
    ]),
    win(5, [{ id: 3, title: '', url: 'https://c.example/', active: true, lastAccessed: 20 }]),
    { id: 6, type: 'popup', tabs: [{ id: 9, title: 'Popup', url: 'https://p.example/' }] },
    { id: 7, type: 'normal', incognito: true, tabs: [{ id: 10, title: 'Private', url: 'https://s.example/' }] },
    win(8, [{ id: 4, title: 'Settings', url: 'edge://settings/', active: true, lastAccessed: 1 }]),
  ], shots, { browser: 'Edge', browserPid: 42 });

  assert.deepEqual(list.map((i) => i.id), ['2', '3', '1', '4']);
  const back = list[0];
  assert.equal(back.subtitle, 'Edge tab · b.example/page');
  assert.deepEqual(back.keywords, ['b.example/page']);
  assert.equal(back.url, 'https://b.example/page');
  assert.deepEqual(back.window, { pid: 42, titleContains: 'Front' });
  assert.deepEqual(back.preview, { capturedAt: 77, front: false });
  assert.deepEqual(back.data, { tab: 2, window: 1 });
  assert.equal(back.badge, '\u{1F50A}');
  assert.equal(list[1].title, 'c.example');                        // no title: the URL
  assert.deepEqual(list[1].preview, { capturedAt: null, front: true }); // the picture is of another page
  assert.equal(list[2].subtitle, 'Edge tab (active) · a.example');
  assert.equal(list[3].url, undefined);                             // not a web page: no URL built-ins
  assert.equal(shortUrl('https://x.example/'), 'x.example');
});

function setup({ windows, settings = normalize({}) } = {}) {
  const clock = new FakeClock();
  const shots = new ShotCache();
  const sent = [];
  const calls = [];
  const state = { windows: windows ?? [win(1, [
    { id: 1, title: 'Front', url: 'https://a.example/', active: true, lastAccessed: 2 },
    { id: 2, title: 'Back', url: 'https://b.example/', active: false, lastAccessed: 1 },
  ])] };
  const allTabs = () => state.windows.flatMap((w) => w.tabs);
  const api = {
    browser: 'Edge',
    version: '0.1.0',
    settings: () => settings,
    windows: async () => structuredClone(state.windows),
    tab: async (id) => structuredClone(allTabs().find((t) => t.id === id) ?? null),
    activate: async (id) => {
      calls.push(['activate', id]);
      const target = allTabs().find((t) => t.id === id);
      for (const t of state.windows.find((w) => w.id === target.windowId).tabs) t.active = t.id === id;
    },
    close: async (id) => {
      calls.push(['close', id]);
      for (const w of state.windows) w.tabs = w.tabs.filter((t) => t.id !== id);
    },
    capture: async (windowId) => {
      const front = state.windows.find((w) => w.id === windowId).tabs.find((t) => t.active);
      calls.push(['capture', front.id]);
      if (api.failCapture) throw new Error('image readback failed');
      return `data:image/jpeg;base64,${front.id}`;
    },
  };
  const plugin = new BrowserPlugin({ api, post: (m) => sent.push(m), shots, clock });
  return { clock, shots, sent, calls, api, plugin, state, settings };
}

async function connect(env, enabled = true, capabilities = undefined) {
  const done = env.plugin.receive({ method: '$/bridge/connected', params: { browserPid: 42, browserExe: 'C:\\e.exe' } });
  await flush();
  const init = env.sent.find((m) => m.method === 'initialize');
  assert.equal(init.params.plugin.pid, 42);
  await env.plugin.receive({ jsonrpc: '2.0', id: init.id, result: capabilities ? { enabled, capabilities } : { enabled } });
  await done;
}

const lastPush = (sent) => sent.filter((m) => m.method === 'results/set').at(-1);
const reply = (sent, id) => sent.find((m) => m.id === id && !m.method);
const activations = (sent) => sent.filter((m) => m.method === 'item/activated').map((m) => m.params);
const ALL = { activeItem: 1, focusAck: 1, identity: 1 };

test('the declaration offers the capabilities; an older launcher agrees to none and sees the plain protocol', async () => {
  assert.deepEqual(declaration({ browser: 'Edge', version: '0.2.0' }).capabilities, ALL);
  const env = setup();
  await connect(env);
  const item = lastPush(env.sent).params.items[0];
  assert.equal('profile' in item, false);
  env.plugin.activated({ id: 2, windowId: 1 });
  assert.deepEqual(activations(env.sent), []);
  await env.plugin.receive({ id: 'a', method: 'invoke', params: { action: 'switch', item: { id: '2', data: { tab: 2 } } } });
  assert.deepEqual(reply(env.sent, 'a').result, {});
});

test('with identity every tab carries the profile key; activations name the tab once, the launcher\'s own as such', async () => {
  const env = setup();
  env.api.profileKey = () => 'p-key';
  await connect(env, true, ALL);
  const items = lastPush(env.sent).params.items;
  assert.ok(items.every((i) => i.profile === 'p-key' && i.private === false));

  env.plugin.activated({ id: 2, windowId: 1 });
  env.plugin.activated({ id: 2, windowId: 1 });                          // the same tab again: once
  env.plugin.activated({ id: 9, windowId: 7, incognito: true });          // never an incognito tab
  await env.plugin.receive({ id: 'a', method: 'invoke', params: { action: 'switch', item: { id: '1', data: { tab: 1 } } } });
  assert.deepEqual(reply(env.sent, 'a').result, { outcome: 'focused' });
  env.plugin.activated({ id: 1, windowId: 1 });
  env.plugin.blurred();                                                    // another app had the focus
  env.plugin.activated({ id: 1, windowId: 1 });
  assert.deepEqual(activations(env.sent), [
    { version: 1, sequence: 1, search: 'tabs', item: '2', window: '1', private: false, cause: 'user', profile: 'p-key' },
    { version: 1, sequence: 2, search: 'tabs', item: '1', window: '1', private: false, cause: 'launcher', profile: 'p-key' },
    { version: 1, sequence: 3, search: 'tabs', item: '1', window: '1', private: false, cause: 'user', profile: 'p-key' },
  ]);
});

test('switching for a hover picture sends no activation, before or after', async () => {
  const env = setup({ settings: normalize({ hoverCapture: true }) });
  env.api.profileKey = () => 'p-key';
  // The browser reports each switch as an activation, as chrome.tabs.onActivated does.
  const activate = env.api.activate;
  env.api.activate = async (id) => {
    await activate(id);
    env.plugin.activated({ id, windowId: 1 });
  };
  await connect(env, true, ALL);
  const answer = env.plugin.receive({ id: 1, method: 'preview', params: { item: { id: '2', data: { tab: 2 } }, windowVisible: true } });
  await env.clock.advance(HOVER_DWELL_MS);
  await env.clock.advance(200);
  await answer;
  assert.deepEqual(env.calls.filter((c) => c[0] === 'activate'), [['activate', 2], ['activate', 1]]);
  assert.deepEqual(activations(env.sent), []);
  await env.clock.advance(200);
  env.plugin.activated({ id: 2, windowId: 1 });                          // later, the user's own switch counts
  assert.equal(activations(env.sent).length, 1);
});

test('after the relay connects it initializes and pushes the tabs; switched off it waits', async () => {
  const env = setup();
  await connect(env);
  assert.deepEqual(lastPush(env.sent).params.items.map((i) => i.title), ['Front', 'Back']);

  const off = setup();
  await connect(off, false);
  assert.equal(lastPush(off.sent), undefined);
  await off.plugin.receive({ method: 'setEnabled', params: { enabled: true } });
  await off.clock.advance(100);
  assert.ok(lastPush(off.sent));
});

test('switch activates the tab; close closes it; a closed tab is gone', async () => {
  const env = setup();
  await connect(env);
  await env.plugin.receive({ id: 'a', method: 'invoke', params: { action: 'switch', item: { id: '2', data: { tab: 2 } } } });
  assert.deepEqual(env.calls, [['activate', 2]]);
  assert.deepEqual(reply(env.sent, 'a').result, {});

  await env.plugin.receive({ id: 'b', method: 'invoke', params: { action: 'close', item: { id: '2', data: { tab: 2 } } } });
  await env.clock.advance(100);
  assert.deepEqual(lastPush(env.sent).params.items.map((i) => i.id), ['1']);

  await env.plugin.receive({ id: 'c', method: 'invoke', params: { action: 'switch', item: { id: '2', data: { tab: 2 } } } });
  assert.equal(reply(env.sent, 'c').error.code, ERRORS.itemGone);
});

test('a preview comes from the cache when the picture is of the same page', async () => {
  const env = setup();
  await connect(env);
  env.shots.set(2, { image: 'data:image/jpeg;base64,AA', capturedAt: 5, url: 'https://b.example/' });
  await env.plugin.receive({ id: 1, method: 'preview', params: { item: { id: '2', data: { tab: 2 } }, windowVisible: false } });
  assert.deepEqual(reply(env.sent, 1).result, { image: 'data:image/jpeg;base64,AA', capturedAt: 5 });
  assert.deepEqual(env.calls, []);
});

test('without a picture and with hover capture off, the answer is no picture and nothing is switched', async () => {
  const env = setup();
  await connect(env);
  await env.plugin.receive({ id: 1, method: 'preview', params: { item: { id: '2', data: { tab: 2 } }, windowVisible: true } });
  assert.deepEqual(reply(env.sent, 1).result, { image: null });
  assert.deepEqual(env.calls, []);
});

test('hover capture switches to the tab after the dwell, takes it and switches back', async () => {
  const env = setup({ settings: normalize({ hoverCapture: true }) });
  await connect(env);
  const asked = env.plugin.receive({ id: 1, method: 'preview', params: { item: { id: '2', data: { tab: 2 } }, windowVisible: true } });
  await env.clock.advance(HOVER_DWELL_MS - 150 - 1);
  assert.deepEqual(env.calls, []);
  await env.clock.advance(1000);
  await asked;
  assert.deepEqual(env.calls, [['activate', 2], ['capture', 2], ['activate', 1]]);
  assert.deepEqual(reply(env.sent, 1).result, { image: 'data:image/jpeg;base64,2', capturedAt: env.shots.peek(2).capturedAt });
  // The list says there's a picture now.
  await env.clock.advance(100);
  assert.equal(lastPush(env.sent).params.items.find((i) => i.id === '2').preview.capturedAt, env.shots.peek(2).capturedAt);
});

test('hover capture switches back even when the capture fails', async () => {
  const env = setup({ settings: normalize({ hoverCapture: true }) });
  await connect(env);
  env.api.failCapture = true;
  const asked = env.plugin.receive({ id: 1, method: 'preview', params: { item: { id: '2', data: { tab: 2 } }, windowVisible: true } });
  await env.clock.advance(2000);
  await asked;
  assert.deepEqual(env.calls, [['activate', 2], ['capture', 2], ['activate', 1]]);
  assert.deepEqual(reply(env.sent, 1).result, { image: null });
});

test('hover capture does nothing when the launcher moved on, or the window is not on screen', async () => {
  const env = setup({ settings: normalize({ hoverCapture: true }) });
  await connect(env);
  const asked = env.plugin.receive({ id: 7, method: 'preview', params: { item: { id: '2', data: { tab: 2 } }, windowVisible: true } });
  await env.clock.advance(100);
  await env.plugin.receive({ method: '$/cancelRequest', params: { id: 7 } });
  await env.clock.advance(2000);
  await asked;
  assert.deepEqual(env.calls, []);
  assert.equal(reply(env.sent, 7).error.code, ERRORS.cancelled);

  await env.plugin.receive({ id: 8, method: 'preview', params: { item: { id: '2', data: { tab: 2 } }, windowVisible: false } });
  assert.deepEqual(reply(env.sent, 8).result, { image: null });
  assert.deepEqual(env.calls, []);
});

test('an unknown request gets method not found; the relay going away fails what was waiting', async () => {
  const env = setup();
  await connect(env);
  await env.plugin.receive({ id: 3, method: 'search', params: {} });
  assert.equal(reply(env.sent, 3).error.code, ERRORS.methodNotFound);
  const waiting = env.plugin.call('initialize', {});
  env.plugin.disconnected();
  await assert.rejects(waiting);
  assert.equal(env.plugin.active, false);
});
