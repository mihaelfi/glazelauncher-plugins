// The pipe client: newline-delimited JSON-RPC 2.0 to the launcher's plugin host, with the spec's reconnect back-off.
import * as net from 'net';
import { StringDecoder } from 'string_decoder';
import { Capability, ErrorCodes, PROTOCOL_VERSION, Timers, agreedCapabilities, realTimers } from './protocol';

export const PIPE_PATH = '\\\\.\\pipe\\GlazeLauncher.Plugins';

export class RpcError extends Error {
  constructor(public readonly code: number, message: string, public readonly data?: unknown) {
    super(message);
  }
}

export interface ConnectionHandlers {
  /** `initialize` succeeded. `enabled` is false while the user has the plugin switched off. */
  onReady(enabled: boolean): void;
  onEnabledChanged(enabled: boolean): void;
  /** The connection ended (after `onReady`). */
  onClosed(): void;
  onRequest(method: string, params: any): Promise<unknown>;
  onNotification(method: string, params: any): void;
}

export interface ConnectionOptions {
  pipePath?: string;
  declaration: () => Record<string, unknown>;
  handlers: ConnectionHandlers;
  log?: (message: string) => void;
  timers?: Timers;
  minDelayMs?: number;
  maxDelayMs?: number;
  initializeTimeoutMs?: number;
}

type Message = { jsonrpc?: string; id?: number | string | null; method?: string; params?: any; result?: any; error?: any };

export class PluginConnection {
  private readonly pipePath: string;
  private readonly timers: Timers;
  private readonly minDelay: number;
  private readonly maxDelay: number;
  private readonly initTimeout: number;
  private readonly log: (message: string) => void;
  private socket: net.Socket | undefined;
  private retryHandle: unknown;
  private initHandle: unknown;
  private delay: number;
  private nextId = 1;
  private initId: number | undefined;
  private stopped = true;
  private lastFailure = '';
  private _ready = false;
  private _enabled = false;
  private _capabilities = new Set<Capability>();

  constructor(private readonly options: ConnectionOptions) {
    this.pipePath = options.pipePath ?? PIPE_PATH;
    this.timers = options.timers ?? realTimers;
    this.minDelay = options.minDelayMs ?? 1000;
    this.maxDelay = options.maxDelayMs ?? 30000;
    this.initTimeout = options.initializeTimeoutMs ?? 10000;
    this.log = options.log ?? (() => {});
    this.delay = this.minDelay;
  }

  /** Connected, initialized and switched on in the launcher. */
  get active(): boolean {
    return this._ready && this._enabled;
  }

  get ready(): boolean {
    return this._ready;
  }

  /** The launcher agreed to this optional capability on the current connection. */
  has(capability: Capability): boolean {
    return this._ready && this._capabilities.has(capability);
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearRetry();
    this.socket?.destroy();
    this.socket = undefined;
  }

  notify(method: string, params: unknown): boolean {
    return this.write({ method, params });
  }

  private connect(): void {
    if (this.stopped) return;
    const socket = net.connect(this.pipePath);
    this.socket = socket;
    const decoder = new StringDecoder('utf8');
    let buffer = '';
    let first = true;
    let wasReady = false;

    socket.on('connect', () => {
      this.lastFailure = '';
      this.log('connected, sending initialize');
      this.initId = this.nextId++;
      this.send(socket, { id: this.initId, method: 'initialize', params: this.options.declaration() });
      this.initHandle = this.timers.setTimeout(() => {
        this.log('no reply to initialize, disconnecting');
        socket.destroy();
      }, this.initTimeout);
    });

    socket.on('data', (chunk: Buffer) => {
      buffer += decoder.write(chunk);
      if (first && buffer.length) {
        if (buffer.charCodeAt(0) === 0xfeff) buffer = buffer.slice(1);
        first = false;
      }
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        let message: Message;
        try {
          message = JSON.parse(line);
        } catch {
          this.log('ignored a line that is not JSON');
          continue;
        }
        if (message && typeof message === 'object' && !Array.isArray(message)) {
          if (this.handle(socket, message)) wasReady = true;
        }
      }
    });

    socket.on('error', (error: NodeJS.ErrnoException) => {
      const code = error.code ?? error.message;
      if (code !== this.lastFailure) {
        this.lastFailure = code;
        this.log(code === 'ENOENT' ? 'launcher not running; retrying quietly' : `pipe error: ${code}`);
      }
    });

    socket.on('close', () => {
      if (this.initHandle !== undefined) this.timers.clearTimeout(this.initHandle);
      this.initHandle = undefined;
      if (this.socket === socket) this.socket = undefined;
      const hadSession = wasReady || this._ready;
      this._ready = false;
      this._enabled = false;
      this._capabilities = new Set();
      // After stop() (the extension is shutting down) nothing is reported: the log and handlers may be gone.
      if (this.stopped) return;
      if (hadSession) {
        this.log('disconnected');
        this.delay = this.minDelay;
        this.options.handlers.onClosed();
      }
      this.scheduleRetry();
    });
  }

  private scheduleRetry(): void {
    if (this.stopped) return;
    this.clearRetry();
    const delay = this.delay;
    this.delay = Math.min(this.delay * 2, this.maxDelay);
    this.retryHandle = this.timers.setTimeout(() => {
      this.retryHandle = undefined;
      this.connect();
    }, delay);
  }

  private clearRetry(): void {
    if (this.retryHandle !== undefined) this.timers.clearTimeout(this.retryHandle);
    this.retryHandle = undefined;
  }

  /** Returns true when the message completed the handshake. */
  private handle(socket: net.Socket, message: Message): boolean {
    if (typeof message.method === 'string') {
      if (message.id !== undefined && message.id !== null) this.handleRequest(socket, message.id, message.method, message.params);
      else this.handleNotification(socket, message.method, message.params);
      return false;
    }
    if (message.id !== undefined && message.id === this.initId) {
      this.initId = undefined;
      if (this.initHandle !== undefined) this.timers.clearTimeout(this.initHandle);
      this.initHandle = undefined;
      if (message.error) {
        const problems = message.error.data?.problems;
        this.log(`initialize refused: ${message.error.message}${Array.isArray(problems) ? ' ' + problems.join('; ') : ''}`);
        socket.destroy();
        return false;
      }
      const result = message.result ?? {};
      if (Array.isArray(result.warnings) && result.warnings.length) this.log(`warnings: ${result.warnings.join('; ')}`);
      if (typeof result.protocolVersion === 'number' && result.protocolVersion !== PROTOCOL_VERSION) {
        this.log(`launcher speaks protocol ${result.protocolVersion}`);
      }
      this._ready = true;
      this._enabled = result.enabled !== false;
      this._capabilities = agreedCapabilities(result);
      this.delay = this.minDelay;
      this.log(`ready (${this._enabled ? 'enabled' : 'switched off in the launcher'})`);
      this.options.handlers.onReady(this._enabled);
      return true;
    }
    return false;
  }

  private handleNotification(socket: net.Socket, method: string, params: any): void {
    switch (method) {
      case 'setEnabled': {
        const enabled = params?.enabled !== false;
        if (enabled === this._enabled) return;
        this._enabled = enabled;
        this.log(enabled ? 'switched on' : 'switched off');
        if (this._ready) this.options.handlers.onEnabledChanged(enabled);
        return;
      }
      case 'exit':
        this.log('launcher is quitting');
        socket.end();
        return;
      case '$/cancelRequest':
        return;
      default:
        this.options.handlers.onNotification(method, params);
    }
  }

  private handleRequest(socket: net.Socket, id: number | string, method: string, params: any): void {
    if (method === 'shutdown') {
      this.send(socket, { id, result: {} });
      return;
    }
    this.options.handlers.onRequest(method, params).then(
      (result) => this.send(socket, { id, result: result ?? {} }),
      (error: unknown) => {
        const rpc = error instanceof RpcError ? error : new RpcError(ErrorCodes.actionFailed, error instanceof Error ? error.message : String(error));
        const payload: Record<string, unknown> = { code: rpc.code, message: rpc.message };
        if (rpc.data !== undefined) payload.data = rpc.data;
        this.send(socket, { id, error: payload });
      },
    );
  }

  private write(message: Record<string, unknown>): boolean {
    if (!this.socket || !this.active) return false;
    return this.send(this.socket, message);
  }

  private send(socket: net.Socket, message: Record<string, unknown>): boolean {
    if (socket.destroyed || !socket.writable) return false;
    socket.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    return true;
  }
}
