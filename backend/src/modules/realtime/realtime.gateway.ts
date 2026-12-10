import { Logger, type OnModuleDestroy } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  type OnGatewayDisconnect,
  type OnGatewayInit,
} from '@nestjs/websockets';
import type { Namespace, Socket } from 'socket.io';
import {
  ClientEvents,
  REALTIME_NAMESPACE,
  ServerEvents,
  plantRoomRequestSchema,
  type ClientToServerEvents,
  type RoomAck,
  type ServerToClientEvents,
} from '@industrix/contracts';
import { DomainEventBus, type DomainEvents } from '../../common/events/domain-events.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { PrincipalService } from '../auth/principal.service.js';
import { TokenService } from '../auth/token.service.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { PlantAccessService } from '../access/plant-access.service.js';
import { DashboardService } from '../dashboard/dashboard.service.js';
import { TelemetryBroadcasterService } from './telemetry-broadcaster.service.js';

interface SocketData {
  user: AuthenticatedUser;
  tokenExp: number;
  expiryTimer?: NodeJS.Timeout;
}

type RealtimeSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
type RealtimeNamespace = Namespace<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

export const plantRoom = (plantId: string) => `plant:${plantId}`;
const MAX_ROOMS_PER_SOCKET = 200;
const REAUTHORIZE_INTERVAL_MS = 60_000;
const SUMMARY_DEBOUNCE_MS = 500;

/**
 * Socket.IO gateway (namespace /realtime).
 *
 * Security model:
 * - The access token is verified in connection middleware, before any event is handled.
 * - Clients only receive data for plant rooms they joined, and joining is authorized per plant.
 * - Sockets are disconnected when their token expires and are periodically re-authorized against the
 *   database, so revoked plant assignments or deactivated users stop receiving data.
 * Consistency model: events are emitted only after the underlying change was committed.
 */
@WebSocketGateway({ namespace: REALTIME_NAMESPACE })
export class RealtimeGateway implements OnGatewayInit, OnGatewayDisconnect, OnModuleDestroy {
  private readonly logger = new Logger(RealtimeGateway.name);
  @WebSocketServer() private readonly nsp: RealtimeNamespace;
  private readonly summaryTimers = new Map<string, NodeJS.Timeout>();
  private reauthTimer: NodeJS.Timeout | null = null;
  private readonly unsubscribers: (() => void)[] = [];

  constructor(
    private readonly tokens: TokenService,
    private readonly principals: PrincipalService,
    private readonly access: PlantAccessService,
    private readonly dashboard: DashboardService,
    private readonly broadcaster: TelemetryBroadcasterService,
    private readonly events: DomainEventBus,
    private readonly prisma: PrismaService,
  ) {}

  afterInit(nsp: RealtimeNamespace): void {
    nsp.use((socket, next) => {
      this.authenticate(socket).then(
        () => next(),
        (err: unknown) => {
          this.logger.debug({ err: err instanceof Error ? err.message : err }, 'Socket authentication rejected');
          next(new Error('UNAUTHORIZED'));
        },
      );
    });

    this.broadcaster.setSink((plantId, event) => this.nsp.to(plantRoom(plantId)).emit(ServerEvents.TelemetryUpdate, event));
    this.unsubscribers.push(
      this.events.on('connectivity.changed', (e) => this.onConnectivity(e)),
      this.events.on('config.changed', (e) => this.scheduleSummary(e.plantId)),
      this.events.on('connection-test.updated', (t) => {
        this.nsp.to(plantRoom(t.plantId)).emit(ServerEvents.ConnectionTest, t);
      }),
    );
    this.reauthTimer = setInterval(() => void this.reauthorizeAll(), REAUTHORIZE_INTERVAL_MS);
    this.reauthTimer.unref();
  }

  onModuleDestroy(): void {
    for (const u of this.unsubscribers) u();
    if (this.reauthTimer) clearInterval(this.reauthTimer);
    for (const t of this.summaryTimers.values()) clearTimeout(t);
    this.summaryTimers.clear();
  }

  handleDisconnect(socket: RealtimeSocket): void {
    if (socket.data.expiryTimer) clearTimeout(socket.data.expiryTimer);
  }

  @SubscribeMessage(ClientEvents.PlantSubscribe)
  async subscribe(@ConnectedSocket() socket: RealtimeSocket, @MessageBody() body: unknown): Promise<RoomAck> {
    const parsed = plantRoomRequestSchema.safeParse(body);
    if (!parsed.success) return { ok: false, error: 'INVALID_PAYLOAD' };
    const { plantId } = parsed.data;

    // Re-read the principal so assignments changed since the handshake are honoured.
    const user = await this.principals.load(socket.data.user.id);
    if (!user) {
      socket.disconnect(true);
      return { ok: false, error: 'FORBIDDEN' };
    }
    socket.data.user = user;
    if (!this.access.canAccess(user, plantId)) return { ok: false, error: 'FORBIDDEN' };
    const plant = await this.prisma.plant.findUnique({ where: { id: plantId }, select: { isActive: true } });
    if (!plant) return { ok: false, error: 'NOT_FOUND' };
    if (socket.rooms.size > MAX_ROOMS_PER_SOCKET) return { ok: false, error: 'FORBIDDEN' };

    await socket.join(plantRoom(plantId));
    socket.emit(ServerEvents.DashboardSummary, await this.dashboard.plantSummary(plantId));
    return { ok: true, plantId };
  }

  @SubscribeMessage(ClientEvents.PlantUnsubscribe)
  async unsubscribe(@ConnectedSocket() socket: RealtimeSocket, @MessageBody() body: unknown): Promise<RoomAck> {
    const parsed = plantRoomRequestSchema.safeParse(body);
    if (!parsed.success) return { ok: false, error: 'INVALID_PAYLOAD' };
    await socket.leave(plantRoom(parsed.data.plantId));
    return { ok: true, plantId: parsed.data.plantId };
  }

  private async authenticate(socket: RealtimeSocket): Promise<void> {
    const auth = socket.handshake.auth as { token?: unknown } | undefined;
    const token = typeof auth?.token === 'string' ? auth.token : null;
    if (!token) throw new Error('missing token');
    const claims = this.tokens.verifyAccessToken(token);
    if (!claims) throw new Error('invalid token');
    const user = await this.principals.load(claims.sub);
    if (!user) throw new Error('inactive user');
    socket.data.user = user;
    socket.data.tokenExp = claims.exp;
    const msUntilExpiry = claims.exp * 1000 - Date.now();
    socket.data.expiryTimer = setTimeout(() => {
      socket.emit(ServerEvents.AuthExpired, { reason: 'TOKEN_EXPIRED' });
      socket.disconnect(true);
    }, Math.max(0, msUntilExpiry));
  }

  private onConnectivity(e: DomainEvents['connectivity.changed']): void {
    const base = {
      plantId: e.plantId,
      gatewayId: e.gatewayId,
      status: e.to,
      previousStatus: e.from,
      lastSeenAt: e.lastSeenAt?.toISOString() ?? null,
      changedAt: e.changedAt.toISOString(),
      reason: e.reason,
    };
    const room = this.nsp.to(plantRoom(e.plantId));
    if (e.entityType === 'DEVICE' && e.deviceId) room.emit(ServerEvents.DeviceStatus, { ...base, deviceId: e.deviceId });
    else room.emit(ServerEvents.GatewayStatus, base);
    this.scheduleSummary(e.plantId);
  }

  /** Debounced per plant: a burst of transitions produces one summary event. */
  private scheduleSummary(plantId: string): void {
    if (this.summaryTimers.has(plantId)) return;
    const timer = setTimeout(() => {
      this.summaryTimers.delete(plantId);
      this.dashboard
        .plantSummary(plantId)
        .then((summary) => this.nsp.to(plantRoom(plantId)).emit(ServerEvents.DashboardSummary, summary))
        .catch((err: unknown) => this.logger.error({ err, plantId }, 'Failed to compute plant summary'));
    }, SUMMARY_DEBOUNCE_MS);
    timer.unref();
    this.summaryTimers.set(plantId, timer);
  }

  private async reauthorizeAll(): Promise<void> {
    try {
      const sockets = await this.nsp.fetchSockets();
      for (const remote of sockets) {
        const user = await this.principals.load(remote.data.user.id);
        if (!user) {
          remote.disconnect(true);
          continue;
        }
        remote.data.user = user;
        for (const room of remote.rooms) {
          if (room.startsWith('plant:') && !this.access.canAccess(user, room.slice(6))) remote.leave(room);
        }
      }
    } catch (err) {
      this.logger.error({ err }, 'Socket re-authorization failed');
    }
  }

  /** Exposed for health reporting. */
  get connectedSockets(): number {
    return this.nsp?.sockets.size ?? 0;
  }
}
