import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Capturer, ShotCache, ViewWatcher, toBase64, withTimeout } from '../extension/lib/capture.js';
import { normalize } from '../extension/lib/settings.js';
import { FakeClock, flush } from './clock.js';

const shot = (image, url = 'https://a.example/') => ({ image, capturedAt: 1, url });

test('the cache drops the least recently used picture beyond its entry or byte budget', () => {
  const cache = new ShotCache({ maxEntries: 2, maxBytes: 10 });
  cache.set(1, shot('aaa'));
  cache.set(2, shot('bbb'));
  cache.get(1); // 2 is now the oldest
  cache.set(3, shot('ccc'));
  assert.deepEqual([...cache.map.keys()], [1, 3]);
  cache.set(4, shot('dddddddd')); // 3 + 8 > 10: 1 goes, then 3
  assert.deepEqual([...cache.map.keys()], [4]);
  assert.equal(cache.bytes, 8);
  cache.set(5, shot('x'.repeat(11))); // larger than the whole budget: not kept
  assert.equal(cache.peek(5), undefined);
  cache.retain((id) => id !== 4);
  assert.equal(cache.size, 0);
  assert.equal(cache.bytes, 0);
});

test('captures are serialized at most two a second and shrunk', async () => {
  const clock = new FakeClock();
  const times = [];
  const capturer = new Capturer({
    captureVisibleTab: async (w) => {
      times.push(clock.now());
      return `full-${w}`;
    },
    shrink: async (url) => url.replace('full', 'small'),
    clock,
  });
  const results = [capturer.capture(1), capturer.capture(2), capturer.capture(3)];
  await clock.advance(2000);
  assert.deepEqual(await Promise.all(results), ['small-1', 'small-2', 'small-3']);
  assert.deepEqual(times.map((t) => t - times[0]), [0, 550, 1100]);
});

test('a capture that hangs times out and the next one still runs', async () => {
  const clock = new FakeClock();
  let calls = 0;
  const capturer = new Capturer({
    captureVisibleTab: () => (++calls === 1 ? new Promise(() => {}) : Promise.resolve('ok')),
    shrink: async (x) => x,
    clock,
  });
  const first = capturer.capture(1);
  const second = capturer.capture(1);
  const failed = assert.rejects(first, /longer than 3000/);
  await clock.advance(5000);
  await failed;
  assert.equal(await second, 'ok');
  await assert.rejects(withTimeout(new Promise(() => {}), 10, { setTimeout: (f) => (f(), 0), clearTimeout() {} }));
});

test('base64 of large arrays', () => {
  const bytes = new Uint8Array(100_000).map((_, i) => i % 251);
  assert.deepEqual(Buffer.from(toBase64(bytes), 'base64'), Buffer.from(bytes));
});

function watcherWith({ tabs, settings = normalize({}) }) {
  const clock = new FakeClock();
  const cache = new ShotCache();
  const captured = [];
  let current = tabs[0];
  const capturer = { capture: async (w) => `img-${current.id}-${w}` };
  const watcher = new ViewWatcher({
    current: async () => current,
    settings: () => settings,
    capturer,
    cache,
    clock,
    onCaptured: (id) => captured.push(id),
  });
  return { clock, cache, captured, watcher, show: (tab) => (current = tab) };
}

const tab = (id, extra = {}) => ({ id, windowId: 9, url: `https://p${id}.example/`, status: 'complete', active: true, ...extra });

test('the tab in view is captured after it settles and again every 30 s', async () => {
  const { clock, cache, captured, watcher } = watcherWith({ tabs: [tab(1)] });
  watcher.poke();
  await clock.advance(399);
  assert.equal(captured.length, 0);
  await clock.advance(1);
  assert.deepEqual(captured, [1]);
  assert.equal(cache.peek(1).image, 'img-1-9');
  await clock.advance(30_000);
  assert.deepEqual(captured, [1, 1]);
});

test('switching tabs while a picture is taken keeps it only for the tab still in front', async () => {
  const t1 = tab(1);
  const env = watcherWith({ tabs: [t1] });
  // The capture resolves after the user moved to tab 2.
  env.watcher.capturer = { capture: async () => { env.show(tab(2)); return 'img'; } };
  env.watcher.poke();
  await env.clock.advance(400);
  assert.equal(env.cache.peek(1), undefined);
  await env.clock.advance(400);
  assert.ok(env.cache.peek(2));
});

test('nothing is captured for a loading tab, a private window, a listed site, or when off', async () => {
  for (const [t, settings] of [
    [tab(1, { status: 'loading' }), normalize({})],
    [tab(1, { incognito: true }), normalize({})],
    [tab(1), normalize({ neverCapture: ['p1.example'] })],
    [tab(1), normalize({ capture: false })],
  ]) {
    const { clock, captured, watcher } = watcherWith({ tabs: [t], settings });
    watcher.poke();
    await clock.advance(1000);
    assert.equal(captured.length, 0);
  }
  const { clock, captured, watcher } = watcherWith({ tabs: [null] });
  watcher.poke();
  await clock.advance(1000);
  assert.equal(captured.length, 0);
  await flush();
});
