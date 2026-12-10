import { io, type Socket } from 'socket.io-client';
import {
  ClientEvents,
  REALTIME_NAMESPACE,
  ServerEvents,
  type ClientToServerEvents,
  type ConnectionTestDto,
  type DashboardSummaryEvent,
  type DeviceStatusEvent,
  type GatewayStatusEvent,
  type RoomAck,
  type ServerToClientEvents,
} from '@industrix/contracts';
import { liveTelemetry, type LiveTelemetryStore } from './live-store';
import { session, type SessionStore } from './session';

export type RealtimeStatus = 'idle' | 'connecting' | 'connected' | 'disconnected';

interface Handlers {
  'device:status': (e: DeviceStatusEvent) => void;
  'gateway:status': (e: GatewayStatusEvent) => void;
  'dashboard:summary': (e: DashboardSummaryEvent) => void;
  'connection-test:update': (e: ConnectionTestDto) => void;
}
type HandlerName = keyof Handlers;

type IxSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

// Inlined at build time; next.config.ts refuses to build without it.
const SOCKET_URL = process.env.NEXT_PUBLIC_SOCKET_URL;

/**
 * Owns the Socket.IO connection for the signed-in user.
 * - The handshake reads the current access token on every (re)connect.
 * - Server-side auth failures and token expiry trigger a session refresh and a reconnect.
 * - Plant rooms are reference-counted and re-joined after every reconnect.
 */
export class RealtimeClient {
  private socket: IxSocket | null = null;
  private readonly rooms = new Map<string, number>();
  private readonly handlers: { [K in HandlerName]: Set<Handlers[K]> } = {
    'device:status': new Set(),
    'gateway:status': new Set(),
    'dashboard:summary': new Set(),
    'connection-test:update': new Set(),
  };
  private readonly statusListeners = new Set<() => void>();
  private status: RealtimeStatus = 'idle';
  private recovering = false;

  constructor(
    private readonly store: SessionStore,
    private readonly live: LiveTelemetryStore,
    private readonly factory: (url: string, opts: Parameters<typeof io>[1]) => IxSocket = (url, opts) => io(url, opts),
  ) {}

  getStatus = (): RealtimeStatus => this.status;

  onStatus = (l: () => void): (() => void) => {
    this.statusListeners.add(l);
    return () => this.statusListeners.delete(l);
  };

  start(): void {
    if (this.socket) return;
    if (!SOCKET_URL) throw new Error('NEXT_PUBLIC_SOCKET_URL was not set when the console was built');
    this.setStatus('connecting');
    const socket = this.factory(`${SOCKET_URL}${REALTIME_NAMESPACE}`, {
      transports: ['websocket'],
      auth: (cb) => cb({ token: this.store.token }),
      reconnectionDelay: 1_000,
      reconnectionDelayMax: 10_000,
    });
    socket.on('connect', () => {
      this.setStatus('connected');
      this.live.resetSequence();
      for (const plantId of this.rooms.keys()) this.join(plantId);
    });
    socket.on('disconnect', (reason) => {
      this.setStatus('disconnected');
      // Server-initiated disconnects (token expiry, revoked access) are not retried automatically.
      if (reason === 'io server disconnect') void this.recover();
    });
    socket.on('connect_error', (err) => {
      this.setStatus('disconnected');
      if (err.message === 'UNAUTHORIZED') void this.recover();
    });
    socket.on(ServerEvents.AuthExpired, () => void this.recover());
    socket.on(ServerEvents.TelemetryUpdate, (e) => this.live.apply(e));
    socket.on(ServerEvents.DeviceStatus, (e) => this.dispatch('device:status', e));
    socket.on(ServerEvents.GatewayStatus, (e) => this.dispatch('gateway:status', e));
    socket.on(ServerEvents.DashboardSummary, (e) => this.dispatch('dashboard:summary', e));
    socket.on(ServerEvents.ConnectionTest, (e) => this.dispatch('connection-test:update', e));
    this.socket = socket;
  }

  stop(): void {
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    this.socket = null;
    this.rooms.clear();
    this.setStatus('idle');
  }

  /** Joins a plant room for as long as the returned function is not called. */
  subscribePlant(plantId: string): () => void {
    const count = this.rooms.get(plantId) ?? 0;
    this.rooms.set(plantId, count + 1);
    if (count === 0 && this.socket?.connected) this.join(plantId);
    return () => {
      const n = (this.rooms.get(plantId) ?? 1) - 1;
      if (n > 0) {
        this.rooms.set(plantId, n);
        return;
      }
      this.rooms.delete(plantId);
      if (this.socket?.connected) this.socket.emit(ClientEvents.PlantUnsubscribe, { plantId }, () => undefined);
    };
  }

  on<K extends HandlerName>(event: K, handler: Handlers[K]): () => void {
    (this.handlers[event] as Set<Handlers[K]>).add(handler);
    return () => (this.handlers[event] as Set<Handlers[K]>).delete(handler);
  }

  private join(plantId: string): void {
    this.socket?.emit(ClientEvents.PlantSubscribe, { plantId }, (ack: RoomAck) => {
      if (!ack.ok) this.rooms.delete(plantId);
    });
  }

  private dispatch<K extends HandlerName>(event: K, payload: Parameters<Handlers[K]>[0]): void {
    for (const h of this.handlers[event]) (h as (p: typeof payload) => void)(payload);
  }

  private async recover(): Promise<void> {
    if (this.recovering || !this.socket) return;
    this.recovering = true;
    try {
      const token = await this.store.refresh();
      if (token && this.socket && !this.socket.connected) this.socket.connect();
    } finally {
      this.recovering = false;
    }
  }

  private setStatus(s: RealtimeStatus): void {
    this.status = s;
    for (const l of this.statusListeners) l();
  }
}

export const realtime = new RealtimeClient(session, liveTelemetry);
