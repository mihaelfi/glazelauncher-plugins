// A clock for tests: time moves only when the test says so, and timers fire in order.
export class FakeClock {
  constructor(start = 1_000_000) {
    this.time = start;
    this.timers = [];
    this.nextHandle = 1;
  }

  now() {
    return this.time;
  }

  setTimeout(fn, ms) {
    const handle = this.nextHandle++;
    this.timers.push({ handle, at: this.time + Math.max(0, ms), fn });
    return handle;
  }

  clearTimeout(handle) {
    this.timers = this.timers.filter((t) => t.handle !== handle);
  }

  sleep(ms) {
    return new Promise((resolve) => this.setTimeout(resolve, ms));
  }

  /** Moves time forward by `ms`, running due timers (and the promise jobs they start) in order. */
  async advance(ms) {
    const end = this.time + ms;
    for (;;) {
      await flush();
      this.timers.sort((a, b) => a.at - b.at || a.handle - b.handle);
      const next = this.timers[0];
      if (!next || next.at > end) break;
      this.timers.shift();
      this.time = next.at;
      next.fn();
    }
    this.time = end;
    await flush();
  }
}

/** Lets pending promise jobs run. */
export async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}
