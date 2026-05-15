import { io, Socket } from 'socket.io-client';
import * as msgpackParser from 'socket.io-msgpack-parser';
import { randomBytes } from 'node:crypto';

export type CookieProvider = () => Promise<string | undefined>;

export class ApiError extends Error {
  constructor(message: string, public readonly raw?: unknown) {
    super(message);
  }
}

/**
 * Either<L, R> as encoded by Code Expert on the wire (io-ts / fp-ts).
 */
type Either<R> =
  | { _tag: 'Right'; right: R }
  | { _tag: 'Left';  left: unknown };

function unwrap<R>(v: unknown, context: string): R {
  // Server sometimes nests Either twice; peel until we hit a concrete value.
  let cur: any = v;
  while (cur && typeof cur === 'object' && (cur._tag === 'Right' || cur._tag === 'Left')) {
    if (cur._tag === 'Left') {
      throw new ApiError(`${context}: server returned Left — ${describeLeft(cur.left)}`, cur.left);
    }
    cur = (cur as Either<R>)._tag === 'Right' ? (cur as any).right : cur;
    if (cur && typeof cur === 'object' && cur._tag === undefined) break;
  }
  return cur as R;
}

function describeLeft(left: unknown): string {
  if (typeof left === 'string') return left;
  if (left && typeof left === 'object') {
    const obj = left as Record<string, unknown>;
    if (typeof obj.message === 'string') return obj.message;
    if (typeof obj.error === 'string')   return obj.error;
    if (typeof obj.reason === 'string')  return obj.reason;
    try { return JSON.stringify(left).slice(0, 300); } catch { /* fall through */ }
  }
  return String(left);
}

export interface SubscriptionHandle {
  unsubscribe(): void;
}

/**
 * Thin wrapper around the Code Expert Socket.IO endpoint.
 *
 * Wire shape observed:
 *   emit("invoke", "<method>", ...args)             — one-shot RPC, server acks with Either<E,R>
 *   emit("subscribe", "<method>", args, subId)      — reactive stream
 *     server pushes [subId, {_tag:"initial", value: …}]
 *                   [subId, {_tag:"update",  value: …}]
 *                   [subId, {_tag:"complete"}]
 *
 * Namespace: /cx
 */
export class ApiClient {
  private socket: Socket | undefined;
  private connectPromise: Promise<Socket> | undefined;
  private readonly subs = new Map<string, (msg: unknown) => void>();

  constructor(private readonly base: string, private readonly cookie: CookieProvider) {}

  /**
   * (Re)open the underlying socket. Idempotent.
   */
  async connect(): Promise<Socket> {
    if (this.socket?.connected) return this.socket;
    if (this.connectPromise) return this.connectPromise;

    const cookieHeader = await this.cookie();
    if (!cookieHeader) throw new ApiError('Not signed in');

    const connectionId = randomBytes(8).toString('base64url');
    const url = new URL(this.base);
    const wssUrl = `${url.protocol === 'http:' ? 'ws:' : 'wss:'}//${url.host}`;

    this.connectPromise = new Promise<Socket>((resolve, reject) => {
      const s = io(`${wssUrl}/cx`, {
        path: '/socket.io',
        transports: ['websocket'],
        parser: msgpackParser,
        query: { connectionId },
        extraHeaders: { Cookie: cookieHeader },
        reconnection: true,
      });

      s.on('connect', () => {
        // App-level handshake (mirrors the web client).
        s.emit('initSocket', { version: '13.11.6' });
        s.emit('initConnection', { connectionId, loggedIn: true });
        resolve(s);
      });
      s.on('connect_error', (e) => reject(new ApiError(`connect: ${e.message}`, e)));

      // Subscription router: server pushes [subId, payload]; route to listener.
      s.onAny((event, ...args) => {
        if (typeof event === 'string' && args.length === 1) {
          const handler = this.subs.get(event);
          if (handler) handler(args[0]);
        }
      });

      this.socket = s;
    });

    return this.connectPromise;
  }

  async disconnect(): Promise<void> {
    this.socket?.disconnect();
    this.socket = undefined;
    this.connectPromise = undefined;
    this.subs.clear();
  }

  /** One-shot RPC: returns the unwrapped Right value, throws on Left. */
  async invoke<R>(method: string, ...args: unknown[]): Promise<R> {
    const s = await this.connect();
    // The server expects a positional `undefined` for no-arg methods (encoded as
    // the `{_ext:0,_v:0}` ext marker by msgpack-parser). socket.io-client strips
    // trailing undefineds, so we make sure at least one arg is always sent.
    const realArgs = args.length === 0 ? [undefined] : args;
    return new Promise<R>((resolve, reject) => {
      const timer = setTimeout(() => reject(new ApiError(`invoke ${method}: timeout`)), 30_000);
      s.emit('invoke', method, ...realArgs, (raw: unknown) => {
        clearTimeout(timer);
        try { resolve(unwrap<R>(raw, method)); }
        catch (e) { reject(e); }
      });
    });
  }

  /**
   * Subscribe to a reactive stream.
   * onUpdate receives the unwrapped `value` payload for both "initial" and "update" frames.
   */
  async subscribe<T>(
    method: string,
    args: unknown,
    onUpdate: (value: T, tag: 'initial' | 'update' | 'complete') => void,
  ): Promise<SubscriptionHandle> {
    const s = await this.connect();
    const subId = randomBytes(10).toString('base64url');

    this.subs.set(subId, (msg) => {
      const m = msg as { _tag?: 'initial' | 'update' | 'complete'; value?: T };
      if (!m || !m._tag) return;
      if (m._tag === 'complete') {
        this.subs.delete(subId);
        onUpdate(undefined as unknown as T, 'complete');
        return;
      }
      onUpdate(unwrap<T>(m.value, method), m._tag);
    });

    s.emit('subscribe', method, args, subId, { options: { compress: true } });

    return {
      unsubscribe: () => {
        this.subs.delete(subId);
        s.emit('unsubscribe', subId);
      },
    };
  }
}
