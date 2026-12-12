import * as assert from 'node:assert/strict';
import * as net from 'node:net';
import { afterEach, test } from 'node:test';
import { ConnectionHandlers, PluginConnection, RpcError } from '../src/connection';
import { Timers } from '../src/protocol';

let counter = 0;
const pipeName = () => `\\\\.\\pipe\\glazelauncher-plugin-test-${process.pid}-${++counter}`;

async function waitFor(condition: () => boolean, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > until) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A stand-in for the launcher's plugin host that records every line it receives. */
class FakeHost {
  readonly server: net.Server;
  readonly received: any[] = [];
  readonly sockets: net.Socket[] = [];
  autoReply: ((m: any) => any) | undefined = (m) =>
    m.method === 'initialize' ? { jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, enabled: true, limits: {} } } : undefined;

  constructor(readonly path: string) {
    this.server = net.createServer((socket) => {
      this.sockets.push(socket);
      let buffer = '';
      socket.on('data', (d) => {
        buffer += d.toString('utf8');
        let i: number;
        while ((i = buffer.indexOf('\n')) >= 0) {
          const m = JSON.parse(buffer.slice(0, i));
          buffer = buffer.slice(i + 1);
          this.received.push(m);
          const reply = this.autoReply?.(m);
          if (reply) socket.write(JSON.stringify(reply) + '\n');
        }
      });
      socket.on('error', () => {});
    });
  }

  listen(): Promise<void> {
    return new Promise((r) => this.server.listen(this.path, r));
  }

  get last(): net.Socket {
    return this.sockets[this.sockets.length - 1];
  }

  send(message: unknown): void {
    this.last.write(JSON.stringify(message) + '\n');
  }

  close(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    return new Promise((r) => this.server.close(() => r()));
  }
}

function recorder() {
  const events: string[] = [];
  const handlers: ConnectionHandlers = {
    onReady: (enabled) => events.push(`ready:${enabled}`),
    onEnabledChanged: (enabled) => events.push(`enabled:${enabled}`),
    onClosed: () => events.push('closed'),
    onRequest: async (method, params) => {
      if (params?.action === 'fail') throw new RpcError(-32002, 'The tab was closed');
      return { echoed: method };
    },
    onNotification: (method) => events.push(`note:${method}`),
  };
  return { events, handlers };
}

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

async function connected(host: FakeHost, extra: Partial<ConstructorParameters<typeof PluginConnection>[0]> = {}) {
  const { events, handlers } = recorder();
  const connection = new PluginConnection({
    pipePath: host.path, declaration: () => ({ protocolVersion: 1, plugin: { id: 'vscode', name: 'VS Code' } }),
    handlers, minDelayMs: 20, maxDelayMs: 80, ...extra,
  });
  cleanup.push(() => connection.stop());
  connection.start();
  return { connection, events };
}

test('sends initialize first, then pushes once ready', async () => {
  const host = new FakeHost(pipeName());
  await host.listen();
  cleanup.push(() => host.close());
  const { connection, events } = await connected(host);
  assert.equal(connection.notify('results/set', {}), false, 'nothing before the reply');
  await waitFor(() => connection.active);
  assert.deepEqual(events, ['ready:true']);
  assert.equal(host.received[0].method, 'initialize');
  assert.equal(host.received[0].jsonrpc, '2.0');
  assert.equal(host.received[0].params.plugin.id, 'vscode');
  assert.ok(connection.notify('results/set', { search: 'tabs', items: [] }));
  await waitFor(() => host.received.length === 2);
  assert.deepEqual(host.received[1], { jsonrpc: '2.0', method: 'results/set', params: { search: 'tabs', items: [] } });
});

test('knows the capabilities the launcher agreed to, and none from an older launcher or after a disconnect', async () => {
  const host = new FakeHost(pipeName());
  await host.listen();
  cleanup.push(() => host.close());
  host.autoReply = (m) => m.method === 'initialize'
    ? { jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, enabled: true, capabilities: { activeItem: 1, focusAck: 1, teleport: 1 } } }
    : undefined;
  const { connection } = await connected(host);
  await waitFor(() => connection.active);
  assert.ok(connection.has('activeItem') && connection.has('focusAck'));
  assert.ok(!connection.has('identity') && !connection.has('project'));

  host.autoReply = (m) => m.method === 'initialize' ? { jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1, enabled: true } } : undefined;
  host.last.destroy();
  await waitFor(() => !connection.active);
  assert.ok(!connection.has('activeItem'));
  await waitFor(() => connection.active);
  assert.ok(!connection.has('activeItem') && !connection.has('focusAck'), 'an older launcher agrees to none');
});

test('reads split lines, CRLF and a BOM', async () => {
  const host = new FakeHost(pipeName());
  host.autoReply = undefined;
  await host.listen();
  cleanup.push(() => host.close());
  const { connection, events } = await connected(host);
  await waitFor(() => host.received.length === 1);
  const reply = JSON.stringify({ jsonrpc: '2.0', id: host.received[0].id, result: { enabled: false } }) + '\r\n';
  host.last.write(Buffer.concat([Buffer.from([0xef, 0xbb]), ]));
  host.last.write(Buffer.concat([Buffer.from([0xbf]), Buffer.from(reply.slice(0, 10))]));
  await new Promise((r) => setTimeout(r, 20));
  host.last.write(reply.slice(10) + JSON.stringify({ jsonrpc: '2.0', method: 'refresh', params: {} }) + '\n');
  await waitFor(() => events.length === 2);
  assert.deepEqual(events, ['ready:false', 'note:refresh']);
  assert.equal(connection.ready, true);
  assert.equal(connection.active, false);
});

test('answers requests with results and protocol errors', async () => {
  const host = new FakeHost(pipeName());
  await host.listen();
  cleanup.push(() => host.close());
  const { connection } = await connected(host);
  await waitFor(() => connection.active);
  host.send({ jsonrpc: '2.0', id: 7, method: 'invoke', params: { action: 'focus' } });
  host.send({ jsonrpc: '2.0', id: 'x', method: 'invoke', params: { action: 'fail' } });
  await waitFor(() => host.received.length === 3);
  const byId = new Map(host.received.slice(1).map((m) => [m.id, m]));
  assert.deepEqual(byId.get(7), { jsonrpc: '2.0', id: 7, result: { echoed: 'invoke' } });
  assert.deepEqual(byId.get('x'), { jsonrpc: '2.0', id: 'x', error: { code: -32002, message: 'The tab was closed' } });
});

test('setEnabled switches pushing off and on', async () => {
  const host = new FakeHost(pipeName());
  await host.listen();
  cleanup.push(() => host.close());
  const { connection, events } = await connected(host);
  await waitFor(() => connection.active);
  host.send({ jsonrpc: '2.0', method: 'setEnabled', params: { enabled: false } });
  await waitFor(() => !connection.active);
  assert.equal(connection.notify('results/set', {}), false);
  host.send({ jsonrpc: '2.0', method: 'setEnabled', params: { enabled: true } });
  await waitFor(() => connection.active);
  assert.deepEqual(events, ['ready:true', 'enabled:false', 'enabled:true']);
});

test('reconnects and initializes again after the launcher goes away', async () => {
  const path = pipeName();
  let host = new FakeHost(path);
  await host.listen();
  const { connection, events } = await connected(host);
  await waitFor(() => connection.active);
  await host.close();
  await waitFor(() => events.includes('closed'));
  assert.equal(connection.active, false);
  host = new FakeHost(path);
  await host.listen();
  cleanup.push(() => host.close());
  await waitFor(() => connection.active);
  assert.equal(host.received[0].method, 'initialize');
  assert.deepEqual(events, ['ready:true', 'closed', 'ready:true']);
});

test('exit from the launcher closes the connection and it comes back', async () => {
  const host = new FakeHost(pipeName());
  await host.listen();
  cleanup.push(() => host.close());
  const { connection, events } = await connected(host);
  await waitFor(() => connection.active);
  host.send({ jsonrpc: '2.0', method: 'exit' });
  await waitFor(() => events.includes('closed'));
  await waitFor(() => host.sockets.length === 2 && connection.active);
});

test('backs off 1 s doubling to 30 s while the launcher is not running', async () => {
  const delays: number[] = [];
  const fire: (() => void)[] = [];
  const timers: Timers = {
    setTimeout: (fn, ms) => { delays.push(ms); fire.push(fn); return fire.length; },
    clearTimeout: () => {},
  };
  const { handlers } = recorder();
  const logs: string[] = [];
  const connection = new PluginConnection({
    pipePath: pipeName(), declaration: () => ({}), handlers, timers, log: (m) => logs.push(m),
  });
  cleanup.push(() => connection.stop());
  connection.start();
  for (let i = 1; i <= 7; i++) {
    await waitFor(() => delays.length === i);
    if (i < 7) fire[i - 1]();
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
  assert.equal(logs.length, 1, 'a missing launcher is logged once');
});

test('stop() ends quietly: no close report and no log after it', async () => {
  const host = new FakeHost(pipeName());
  await host.listen();
  cleanup.push(() => host.close());
  const logs: string[] = [];
  const { connection, events } = await connected(host, { log: (m) => logs.push(m) });
  await waitFor(() => connection.active);
  const logged = logs.length;
  connection.stop();
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(events, ['ready:true']);
  assert.equal(logs.length, logged);
  assert.equal(host.sockets.length, 1, 'no reconnect');
});

test('a refused declaration disconnects and keeps backing off', async () => {
  const host = new FakeHost(pipeName());
  host.autoReply = (m) => ({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'Invalid declaration', data: { problems: ['bad'] } } });
  await host.listen();
  cleanup.push(() => host.close());
  const logs: string[] = [];
  const { connection, events } = await connected(host, { log: (m) => logs.push(m), minDelayMs: 10, maxDelayMs: 40 });
  await waitFor(() => host.sockets.length >= 3);
  assert.equal(connection.ready, false);
  assert.deepEqual(events, []);
  assert.ok(logs.some((l) => l.includes('initialize refused: Invalid declaration bad')));
});
