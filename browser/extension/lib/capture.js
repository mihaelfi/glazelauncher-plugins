// Tab pictures: an in-memory cache, a capturer that respects the browser's rate limit, and the rule for when to take
// them. Browser APIs come in through small injected functions, so this runs under node:test.
import { mayCapture } from './settings.js';

export const MAX_ENTRIES = 200;
export const MAX_BYTES = 20 * 1024 * 1024;
/** Chrome allows two captureVisibleTab calls a second. */
export const MIN_GAP_MS = 550;
export const CAPTURE_TIMEOUT_MS = 3000;
/** Wait after a tab comes into view before its picture is taken (the page settles). */
export const SETTLE_MS = 400;
/** A tab that stays in view gets a new picture this often. */
export const REFRESH_MS = 30_000;

/** Pictures by tab id, least recently used out first, within an entry and a byte budget. Memory only. */
export class ShotCache {
  constructor({ maxEntries = MAX_ENTRIES, maxBytes = MAX_BYTES } = {}) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.map = new Map();
    this.bytes = 0;
  }

  get size() {
    return this.map.size;
  }

  /** The picture of a tab ({ image, capturedAt, url }), marking it recently used. */
  get(tabId) {
    const shot = this.map.get(tabId);
    if (!shot) return undefined;
    this.map.delete(tabId);
    this.map.set(tabId, shot);
    return shot;
  }

  peek(tabId) {
    return this.map.get(tabId);
  }

  set(tabId, shot) {
    this.delete(tabId);
    const entry = { ...shot, bytes: shot.image.length };
    if (entry.bytes > this.maxBytes) return;
    this.map.set(tabId, entry);
    this.bytes += entry.bytes;
    for (const [id, old] of this.map) {
      if (this.map.size <= this.maxEntries && this.bytes <= this.maxBytes) break;
      this.map.delete(id);
      this.bytes -= old.bytes;
    }
  }

  delete(tabId) {
    const old = this.map.get(tabId);
    if (!old) return false;
    this.map.delete(tabId);
    this.bytes -= old.bytes;
    return true;
  }

  /** Keeps only the tabs for which `keep(tabId)` is true. */
  retain(keep) {
    for (const id of [...this.map.keys()]) if (!keep(id)) this.delete(id);
  }

  clear() {
    this.map.clear();
    this.bytes = 0;
  }
}

/** Rejects after `ms` (a capture can hang when the window is hidden). */
export function withTimeout(promise, ms, clock, what = 'capture') {
  return new Promise((resolve, reject) => {
    const timer = clock.setTimeout(() => reject(new Error(`${what} took longer than ${ms} ms`)), ms);
    promise.then(
      (value) => {
        clock.clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clock.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Takes pictures one at a time, at most two a second, each with a timeout, and shrinks them.
 * `captureVisibleTab(windowId)` returns a data URL; `shrink(dataUrl)` returns a smaller one.
 */
export class Capturer {
  constructor({ captureVisibleTab, shrink, clock, minGapMs = MIN_GAP_MS, timeoutMs = CAPTURE_TIMEOUT_MS }) {
    this.captureVisibleTab = captureVisibleTab;
    this.shrink = shrink;
    this.clock = clock;
    this.minGapMs = minGapMs;
    this.timeoutMs = timeoutMs;
    this.last = -Infinity;
    this.queue = Promise.resolve();
  }

  /** The window's visible tab as a small JPEG data URL; throws when the browser refuses or times out. */
  capture(windowId) {
    const run = async () => {
      const wait = this.last + this.minGapMs - this.clock.now();
      if (wait > 0) await this.clock.sleep(wait);
      this.last = this.clock.now();
      try {
        const full = await withTimeout(this.captureVisibleTab(windowId), this.timeoutMs, this.clock);
        return await this.shrink(full);
      } finally {
        this.last = this.clock.now();
      }
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => {});
    return result;
  }
}

/**
 * Captures the tab the user is looking at: the active tab of the focused window, once it has loaded and settled, and
 * again every {@link REFRESH_MS} while it stays in view. A window that isn't focused may be hidden (another workspace),
 * where the browser only returns its last frame, so nothing is taken then.
 */
export class ViewWatcher {
  /**
   * @param deps.current       async () => the active tab of the focused window, or null when no browser window is focused
   * @param deps.settings      () => normalized settings
   * @param deps.capturer      a Capturer
   * @param deps.cache         a ShotCache
   * @param deps.clock         { now, setTimeout, clearTimeout, sleep }
   * @param deps.onCaptured    (tabId) => void: a new picture is in the cache
   */
  constructor({ current, settings, capturer, cache, clock, onCaptured, log = () => {}, settleMs = SETTLE_MS, refreshMs = REFRESH_MS }) {
    Object.assign(this, { current, settings, capturer, cache, clock, onCaptured, log, settleMs, refreshMs });
    this.timer = undefined;
    this.running = false;
    this.failures = 0;
  }

  /** Something changed what's in view (tab activated or loaded, window focus): look again after the settle time. */
  poke() {
    this.schedule(this.settleMs);
  }

  stop() {
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer);
    this.timer = undefined;
  }

  schedule(ms) {
    this.stop();
    this.timer = this.clock.setTimeout(() => {
      this.timer = undefined;
      this.look();
    }, ms);
  }

  async look() {
    if (this.running) return this.poke();
    this.running = true;
    try {
      const settings = this.settings();
      const tab = await this.current();
      if (!tab || tab.status !== 'complete') return;
      if (!mayCapture(tab, settings)) return;
      const shot = this.cache.peek(tab.id);
      // A fresh enough picture of the same page needs no new one yet.
      if (shot && shot.url === tab.url && this.clock.now() - shot.capturedAt < this.refreshMs - 50) {
        this.schedule(this.refreshMs - (this.clock.now() - shot.capturedAt));
        return;
      }
      const image = await this.capturer.capture(tab.windowId);
      // The user may have moved on while it was taken: keep it only if the same tab is still in front.
      const after = await this.current();
      if (!after || after.id !== tab.id || after.url !== tab.url) return this.poke();
      this.cache.set(tab.id, { image, capturedAt: this.clock.now(), url: tab.url });
      this.failures = 0;
      this.onCaptured(tab.id);
      this.schedule(this.refreshMs);
    } catch (error) {
      this.failures++;
      if (this.failures <= 3) this.log(`capture failed: ${error?.message ?? error}`);
      this.schedule(this.refreshMs);
    } finally {
      this.running = false;
    }
  }
}

/** Base64 of bytes, in chunks (no stack overflow on large arrays). */
export function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
