/**
 * WebSocket bridge to the "Claude Bridge for Zen" browser extension.
 * The server listens on the first free port of EXTENSION_PORTS; the extension
 * connects to every port of the range, so several MCP servers can coexist.
 */

import { WebSocketServer, WebSocket } from 'ws';
import type { IncomingMessage } from 'node:http';
import { log, logDebug } from '../utils/logger.js';

export const EXTENSION_PORTS = [28282, 28283, 28284, 28285, 28286];

const REQUEST_TIMEOUT_MS = 60000;

interface Pending {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class ExtensionBridge {
  private server: WebSocketServer | null = null;
  private socket: WebSocket | null = null;
  private port: number | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private waiters: Array<() => void> = [];

  async listen(ports: number[] = EXTENSION_PORTS): Promise<number> {
    if (this.server && this.port !== null) {
      return this.port;
    }
    for (const port of ports) {
      try {
        this.server = await this.tryListen(port);
        this.port = port;
        log(`Waiting for the Zen extension on ws://127.0.0.1:${port}`);
        return port;
      } catch {
        logDebug(`Port ${port} busy, trying next`);
      }
    }
    throw new Error(
      `All bridge ports (${ports[0]}-${ports[ports.length - 1]}) are in use by other Claude sessions. Close one and retry.`
    );
  }

  private tryListen(port: number): Promise<WebSocketServer> {
    return new Promise((resolve, reject) => {
      const server = new WebSocketServer({
        host: '127.0.0.1',
        port,
        verifyClient: (info: { origin: string; req: IncomingMessage }) =>
          typeof info.origin === 'string' && info.origin.startsWith('moz-extension://'),
      });
      server.once('listening', () => {
        server.on('connection', (socket) => this.attach(socket));
        resolve(server);
      });
      server.once('error', (error) => {
        server.close();
        reject(error);
      });
    });
  }

  private attach(socket: WebSocket): void {
    if (this.socket && this.socket !== socket) {
      this.socket.close();
    }
    this.socket = socket;
    log('Zen extension connected');

    socket.on('message', (data) => {
      let message: { id?: number; result?: unknown; error?: string };
      try {
        message = JSON.parse((data as Buffer).toString('utf8'));
      } catch {
        return;
      }
      if (typeof message.id !== 'number') {
        return;
      }
      const entry = this.pending.get(message.id);
      if (!entry) {
        return;
      }
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error !== undefined) {
        entry.reject(new Error(message.error));
      } else {
        entry.resolve(message.result);
      }
    });

    socket.on('close', () => {
      if (this.socket === socket) {
        this.socket = null;
        log('Zen extension disconnected');
        for (const [id, entry] of this.pending) {
          clearTimeout(entry.timer);
          entry.reject(new Error('Zen extension disconnected (Zen closed or extension reloaded)'));
          this.pending.delete(id);
        }
      }
    });

    const waiters = this.waiters;
    this.waiters = [];
    waiters.forEach((wake) => wake());
  }

  isConnected(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  async waitForConnection(timeoutMs: number): Promise<boolean> {
    if (this.isConnected()) {
      return true;
    }
    return await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== wake);
        resolve(false);
      }, timeoutMs);
      const wake = () => {
        clearTimeout(timer);
        resolve(true);
      };
      this.waiters.push(wake);
    });
  }

  async request<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const socket = this.socket;
    if (socket?.readyState !== WebSocket.OPEN) {
      throw new Error('Zen extension not connected');
    }
    const id = this.nextId++;
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Zen extension did not answer "${method}" within 60 s`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async close(): Promise<void> {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Bridge closed'));
    }
    this.pending.clear();
    this.socket?.close();
    this.socket = null;
    const server = this.server;
    this.server = null;
    this.port = null;
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
}
