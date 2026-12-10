import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  CreateGatewayInput,
  GatewayCredentials,
  GatewayDto,
  GatewayWithCredentials,
  ListGatewaysQuery,
  Paginated,
  UpdateGatewayInput,
} from '@industrix/contracts';
import { topics } from '@industrix/contracts';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/app-config.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { isUniqueViolation } from '../../common/prisma/prisma-errors.js';
import { Errors } from '../../common/http/app-exception.js';
import { pageArgs, paginated } from '../../common/http/pagination.js';
import type { RequestMeta } from '../../common/http/request-context.js';
import { generateSecret, sha256 } from '../../common/security/crypto.js';
import { DomainEventBus } from '../../common/events/domain-events.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AuditService, diffFields } from '../audit/audit.service.js';
import { PlantAccessService } from '../access/plant-access.service.js';
import { BrokerCommandError, BrokerProvisioningService } from '../broker/broker-provisioning.service.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { gatewayInclude, toGatewayDto } from './gateway.mapper.js';

/** Broker round trips happen inside the transaction; give them room beyond Prisma's 5 s default. */
const TX_OPTIONS = { timeout: 20_000, maxWait: 5_000 };

@Injectable()
export class GatewaysService {
  private readonly logger = new Logger(GatewaysService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: PlantAccessService,
    private readonly audit: AuditService,
    private readonly broker: BrokerProvisioningService,
    private readonly events: DomainEventBus,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private dto = (g: Parameters<typeof toGatewayDto>[0]) => toGatewayDto(g, this.config.health.defaultOfflineTimeoutSeconds);

  async list(user: AuthenticatedUser, q: ListGatewaysQuery): Promise<Paginated<GatewayDto>> {
    const where: Prisma.GatewayWhereInput = {
      plantId: this.access.scope(user, q.plantId),
      status: q.status,
      isActive: q.isActive,
      ...(q.search
        ? { OR: [{ code: { contains: q.search, mode: 'insensitive' } }, { name: { contains: q.search, mode: 'insensitive' } }] }
        : {}),
    };
    const orderBy: Prisma.GatewayOrderByWithRelationInput =
      q.sortBy === 'lastSeenAt' ? { lastSeenAt: { sort: q.sortOrder, nulls: 'last' } } : { [q.sortBy]: q.sortOrder };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.gateway.findMany({ where, include: gatewayInclude, orderBy, ...pageArgs(q) }),
      this.prisma.gateway.count({ where }),
    ]);
    return paginated(rows.map(this.dto), total, q);
  }

  async get(user: AuthenticatedUser, id: string): Promise<GatewayDto> {
    const g = await this.prisma.gateway.findFirst({ where: { id, plantId: this.access.scope(user) }, include: gatewayInclude });
    if (!g) throw Errors.notFound('Gateway');
    return this.dto(g);
  }

  async create(input: CreateGatewayInput, actor: AuthenticatedUser, meta: RequestMeta): Promise<GatewayWithCredentials> {
    const plant = await this.prisma.plant.findUnique({ where: { id: input.plantId } });
    if (!plant) throw Errors.validation('Plant does not exist', [{ path: 'plantId', message: 'Unknown plant' }]);
    if (!plant.isActive) throw Errors.conflict('Gateways cannot be registered on an inactive plant');

    const secret = generateSecret(32);
    const issuedAt = new Date();
    try {
      const gateway = await this.prisma.$transaction(async (tx) => {
        const created = await tx.gateway.create({
          data: {
            plantId: input.plantId,
            code: input.code,
            name: input.name,
            description: input.description,
            offlineTimeoutSeconds: input.offlineTimeoutSeconds,
            metadata: input.metadata,
            secretHash: sha256(secret),
            credentialsIssuedAt: issuedAt,
          },
          include: gatewayInclude,
        });
        await this.audit.record(
          {
            action: 'GATEWAY_CREATED',
            entityType: 'GATEWAY',
            entityId: created.id,
            plantId: created.plantId,
            actorId: actor.id,
            meta,
            details: { code: input.code, name: input.name, plantCode: plant.code },
          },
          tx,
        );
        // Provision last: if the broker refuses, the transaction rolls back and nothing is persisted.
        await this.provision(() => this.broker.ensureGateway(plant.code, input.code, secret));
        return created;
      }, TX_OPTIONS);
      this.events.emit('config.changed', { entity: 'GATEWAY', id: gateway.id, plantId: gateway.plantId, gatewayId: gateway.id });
      return { gateway: this.dto(gateway), credentials: this.credentials(plant.code, input.code, secret, issuedAt) };
    } catch (err) {
      if (isUniqueViolation(err)) throw Errors.conflict('A gateway with this code already exists', [{ path: 'code', message: 'Already in use' }]);
      throw err;
    }
  }

  async update(id: string, input: UpdateGatewayInput, actor: AuthenticatedUser, meta: RequestMeta): Promise<GatewayDto> {
    const before = await this.prisma.gateway.findUnique({ where: { id } });
    if (!before) throw Errors.notFound('Gateway');
    const data: Prisma.GatewayUpdateInput = {
      name: input.name,
      description: input.description,
      offlineTimeoutSeconds: input.offlineTimeoutSeconds,
      metadata: input.metadata,
    };
    await this.prisma.$transaction(async (tx) => {
      await tx.gateway.update({ where: { id }, data });
      await this.audit.record(
        { action: 'GATEWAY_UPDATED', entityType: 'GATEWAY', entityId: id, plantId: before.plantId, actorId: actor.id, meta, details: diffFields(before, input) },
        tx,
      );
    });
    this.events.emit('config.changed', { entity: 'GATEWAY', id, plantId: before.plantId, gatewayId: id });
    return this.get(actor, id);
  }

  /** Issues a new secret. The previous secret stops working immediately on the broker and over HTTP. */
  async rotateCredentials(id: string, actor: AuthenticatedUser, meta: RequestMeta): Promise<GatewayWithCredentials> {
    const gw = await this.prisma.gateway.findUnique({ where: { id }, include: { plant: true } });
    if (!gw) throw Errors.notFound('Gateway');
    const secret = generateSecret(32);
    const issuedAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.gateway.update({ where: { id }, data: { secretHash: sha256(secret), credentialsIssuedAt: issuedAt } });
      await this.audit.record(
        { action: 'GATEWAY_CREDENTIALS_ROTATED', entityType: 'GATEWAY', entityId: id, plantId: gw.plantId, actorId: actor.id, meta },
        tx,
      );
      await this.provision(() => this.broker.ensureGateway(gw.plant.code, gw.code, secret));
      if (!gw.isActive) await this.provision(() => this.broker.setEnabled(gw.code, false));
    }, TX_OPTIONS);
    return { gateway: await this.get(actor, id), credentials: this.credentials(gw.plant.code, gw.code, secret, issuedAt) };
  }

  /** Deactivation disables (and disconnects) the broker client; telemetry is rejected from then on. */
  async setActive(id: string, isActive: boolean, actor: AuthenticatedUser, meta: RequestMeta): Promise<GatewayDto> {
    const gw = await this.prisma.gateway.findUnique({ where: { id } });
    if (!gw) throw Errors.notFound('Gateway');
    if (gw.isActive !== isActive) {
      await this.prisma.$transaction(async (tx) => {
        await tx.gateway.update({ where: { id }, data: { isActive } });
        await this.audit.record(
          { action: isActive ? 'GATEWAY_ACTIVATED' : 'GATEWAY_DEACTIVATED', entityType: 'GATEWAY', entityId: id, plantId: gw.plantId, actorId: actor.id, meta },
          tx,
        );
        await this.provision(() => this.broker.setEnabled(gw.code, isActive));
      }, TX_OPTIONS);
      this.events.emit('config.changed', { entity: 'GATEWAY', id, plantId: gw.plantId, gatewayId: id });
    }
    return this.get(actor, id);
  }

  private credentials(plantCode: string, gatewayCode: string, password: string, issuedAt: Date): GatewayCredentials {
    return { username: gatewayCode, password, topicPrefix: `${topics.gatewayPrefix(plantCode, gatewayCode)}/`, issuedAt: issuedAt.toISOString() };
  }

  private async provision(op: () => Promise<void>): Promise<void> {
    try {
      await op();
    } catch (err) {
      if (err instanceof BrokerCommandError) {
        this.logger.error({ command: err.command, brokerError: err.brokerError }, 'Broker provisioning failed');
        throw Errors.serviceUnavailable('BROKER_PROVISIONING_FAILED', 'The MQTT broker rejected the provisioning request');
      }
      throw err;
    }
  }
}
