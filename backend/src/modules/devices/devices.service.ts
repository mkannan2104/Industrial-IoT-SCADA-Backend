import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import {
  PROTOCOL_LABELS,
  parseProtocolConfig,
  protocolSupportedByType,
  sameSourceFamily,
  topics,
  type ChangeCollectionInput,
  type CreateDeviceInput,
  type DeviceCredentials,
  type DeviceDto,
  type DeviceProtocol,
  type DeviceSaveResult,
  type DeviceWithCredentials,
  type ListDevicesQuery,
  type Paginated,
  type ProtocolConfig,
  type UpdateDeviceInput,
} from '@industrix/contracts';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/app-config.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { isUniqueViolation } from '../../common/prisma/prisma-errors.js';
import { AppException, Errors } from '../../common/http/app-exception.js';
import { iso, pageArgs, paginated } from '../../common/http/pagination.js';
import type { RequestMeta } from '../../common/http/request-context.js';
import { generateSecret, sha256 } from '../../common/security/crypto.js';
import { DomainEventBus } from '../../common/events/domain-events.js';
import { Prisma } from '../../generated/prisma/client.js';
import { busConflicts, FIELD_BUS_PROTOCOLS, SERIAL_BUS_PROTOCOLS, TCP_BUS_PROTOCOLS } from './bus-rules.js';
import { displayValue, jsonObject, primitiveRecord, stringRecord } from '../../common/utils/json.js';
import { AuditService, diffFields } from '../audit/audit.service.js';
import { PlantAccessService } from '../access/plant-access.service.js';
import { BrokerCommandError, BrokerProvisioningService } from '../broker/broker-provisioning.service.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';

/** Broker round trips happen inside the transaction; give them room beyond Prisma's 5 s default. */
const TX_OPTIONS = { timeout: 20_000, maxWait: 5_000 };

/** Validates settings for the protocol and applies defaults; 400 with `protocolConfig.<field>` paths otherwise. */
export function normalizeProtocolConfig(protocol: DeviceProtocol, config: unknown): ProtocolConfig {
  const parsed = parseProtocolConfig(protocol, config);
  if (!parsed.success) {
    throw Errors.validation(
      `Invalid ${protocol} settings`,
      parsed.issues.map((i) => ({ path: i.path ? `protocolConfig.${i.path}` : 'protocolConfig', message: i.message })),
    );
  }
  return parsed.data;
}

/** The protocol must be offered for the device type (the same rule the create schema enforces). */
function assertProtocolForType(type: CreateDeviceInput['type'], protocol: DeviceProtocol): void {
  if (protocolSupportedByType(type, protocol)) return;
  throw Errors.validation('Protocol is not supported by this device type', [
    { path: 'protocol', message: `${PROTOCOL_LABELS[protocol]} is not available for ${type}` },
  ]);
}

/**
 * Rejects settings that clash with other active devices of the same plant (shared serial line, duplicate Modbus
 * TCP / Ethernet unit). Runs inside the write transaction under a per-plant lock, so concurrent saves cannot both pass.
 */
async function assertBusConsistent(
  tx: Prisma.TransactionClient,
  candidate: { id?: string; plantId: string; protocol: DeviceProtocol; config: ProtocolConfig },
): Promise<void> {
  if (!FIELD_BUS_PROTOCOLS.includes(candidate.protocol)) return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`device-bus:${candidate.plantId}`}))`;
  const family = SERIAL_BUS_PROTOCOLS.includes(candidate.protocol) ? SERIAL_BUS_PROTOCOLS : TCP_BUS_PROTOCOLS;
  const peers = await tx.device.findMany({
    where: { plantId: candidate.plantId, isActive: true, protocol: { in: [...family] } },
    select: { id: true, code: true, protocol: true, protocolConfig: true },
  });
  const issues = busConflicts(candidate, peers);
  if (issues.length > 0) {
    throw new AppException(HttpStatus.CONFLICT, 'BUS_CONFLICT', 'These settings clash with other devices in the same plant', issues);
  }
}

/**
 * Device codes are MQTT usernames of remote-agent devices; they must never collide with the platform's own broker
 * accounts (provisioning a device would otherwise take over the account).
 */
function assertCodeNotReserved(code: string, config: AppConfig): void {
  const reserved = [config.mqtt.username, config.collector.username].map((u) => u.toLowerCase());
  if (reserved.includes(code.toLowerCase())) {
    throw Errors.validation('This code is reserved', [{ path: 'code', message: 'Reserved for a platform service account; choose another code' }]);
  }
}

const deviceInclude = {
  plant: { select: { id: true, code: true, name: true } },
  _count: { select: { tags: true } },
} satisfies Prisma.DeviceInclude;

type DeviceRow = Prisma.DeviceGetPayload<{ include: typeof deviceInclude }>;

@Injectable()
export class DevicesService {
  private readonly logger = new Logger(DevicesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: PlantAccessService,
    private readonly audit: AuditService,
    private readonly broker: BrokerProvisioningService,
    private readonly events: DomainEventBus,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private toDto = (d: DeviceRow): DeviceDto => ({
    id: d.id,
    code: d.code,
    name: d.name,
    description: d.description,
    type: d.type,
    protocol: d.protocol,
    manufacturer: d.manufacturer,
    model: d.model,
    serialNumber: d.serialNumber,
    protocolConfig: primitiveRecord(d.protocolConfig),
    collection: d.collection,
    plant: d.plant,
    status: d.status,
    isActive: d.isActive,
    lastSeenAt: iso(d.lastSeenAt),
    statusChangedAt: iso(d.statusChangedAt),
    offlineTimeoutSeconds: d.offlineTimeoutSeconds,
    effectiveOfflineTimeoutSeconds: d.offlineTimeoutSeconds ?? this.config.health.defaultOfflineTimeoutSeconds,
    metadata: { ...stringRecord(d.metadata), ...reportedAsMetadata(d.reported) },
    credentialsIssuedAt: iso(d.credentialsIssuedAt),
    tagCount: d._count.tags,
    createdAt: d.createdAt.toISOString(),
    updatedAt: d.updatedAt.toISOString(),
  });

  async list(user: AuthenticatedUser, q: ListDevicesQuery): Promise<Paginated<DeviceDto>> {
    const where: Prisma.DeviceWhereInput = {
      plantId: this.access.scope(user, q.plantId),
      type: q.type,
      protocol: q.protocol,
      collection: q.collection,
      status: q.status,
      isActive: q.isActive,
      ...(q.search
        ? { OR: [{ code: { contains: q.search, mode: 'insensitive' } }, { name: { contains: q.search, mode: 'insensitive' } }] }
        : {}),
    };
    const orderBy: Prisma.DeviceOrderByWithRelationInput =
      q.sortBy === 'lastSeenAt' ? { lastSeenAt: { sort: q.sortOrder, nulls: 'last' } } : { [q.sortBy]: q.sortOrder };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.device.findMany({ where, include: deviceInclude, orderBy, ...pageArgs(q) }),
      this.prisma.device.count({ where }),
    ]);
    return paginated(rows.map(this.toDto), total, q);
  }

  async get(user: AuthenticatedUser, id: string): Promise<DeviceDto> {
    const d = await this.prisma.device.findFirst({ where: { id, plantId: this.access.scope(user) }, include: deviceInclude });
    if (!d) throw Errors.notFound('Device');
    return this.toDto(d);
  }

  /**
   * Registers a device. PLATFORM devices (the default) are read by the platform collector and get no broker
   * identity; REMOTE_AGENT devices get their own broker client, and their credentials are returned exactly once.
   */
  async create(input: CreateDeviceInput, actor: AuthenticatedUser, meta: RequestMeta): Promise<DeviceSaveResult> {
    const plant = await this.prisma.plant.findUnique({ where: { id: input.plantId } });
    if (!plant) throw Errors.validation('Plant does not exist', [{ path: 'plantId', message: 'Unknown plant' }]);
    if (!plant.isActive) throw Errors.conflict('Devices cannot be registered on an inactive plant');
    assertCodeNotReserved(input.code, this.config);
    assertProtocolForType(input.type, input.protocol);
    const protocolConfig = normalizeProtocolConfig(input.protocol, input.protocolConfig);

    const remote = input.collection === 'REMOTE_AGENT';
    const secret = remote ? generateSecret(32) : null;
    const issuedAt = remote ? new Date() : null;
    try {
      const device = await this.prisma.$transaction(async (tx) => {
        await assertBusConsistent(tx, { plantId: plant.id, protocol: input.protocol, config: protocolConfig });
        const created = await tx.device.create({
          data: {
            plantId: plant.id,
            code: input.code,
            name: input.name,
            description: input.description,
            type: input.type,
            protocol: input.protocol,
            manufacturer: input.manufacturer,
            model: input.model,
            serialNumber: input.serialNumber,
            protocolConfig,
            collection: input.collection,
            offlineTimeoutSeconds: input.offlineTimeoutSeconds,
            metadata: input.metadata,
            secretHash: secret === null ? null : sha256(secret),
            credentialsIssuedAt: issuedAt,
          },
          include: deviceInclude,
        });
        await this.audit.record(
          {
            action: 'DEVICE_CREATED',
            entityType: 'DEVICE',
            entityId: created.id,
            plantId: created.plantId,
            actorId: actor.id,
            meta,
            details: {
              code: input.code,
              name: input.name,
              type: input.type,
              protocol: input.protocol,
              collection: input.collection,
              plantCode: plant.code,
            },
          },
          tx,
        );
        // Provision last: if the broker refuses, the transaction rolls back and nothing is persisted.
        if (secret !== null) await this.provision(() => this.broker.ensureDevice(plant.code, input.code, secret));
        return created;
      }, TX_OPTIONS);
      this.events.emit('config.changed', { entity: 'DEVICE', id: device.id, plantId: device.plantId, deviceId: device.id });
      return {
        device: this.toDto(device),
        credentials: secret !== null && issuedAt !== null ? this.credentials(plant.code, input.code, secret, issuedAt) : null,
      };
    } catch (err) {
      if (isUniqueViolation(err)) throw Errors.conflict('A device with this code already exists', [{ path: 'code', message: 'Already in use' }]);
      throw err;
    }
  }

  async update(id: string, input: UpdateDeviceInput, actor: AuthenticatedUser, meta: RequestMeta): Promise<DeviceDto> {
    const before = await this.prisma.device.findUnique({ where: { id } });
    if (!before) throw Errors.notFound('Device');
    const data = { ...input };
    const protocol = input.protocol ?? before.protocol;
    assertProtocolForType(input.type ?? before.type, protocol);
    const settingsChanged = input.protocol !== undefined || input.protocolConfig !== undefined;
    if (settingsChanged) {
      // Settings are validated against the resulting protocol, so changing the protocol requires matching settings.
      data.protocolConfig = normalizeProtocolConfig(protocol, input.protocolConfig ?? primitiveRecord(before.protocolConfig));
    }
    await this.prisma.$transaction(async (tx) => {
      if (!sameSourceFamily(before.protocol, protocol)) {
        // Tag sources are protocol-specific (registers vs nodes); they must be cleared deliberately, not reinterpreted.
        const mapped = await tx.tag.count({ where: { deviceId: id, source: { not: Prisma.DbNull } } });
        if (mapped > 0) {
          throw new AppException(
            HttpStatus.CONFLICT,
            'TAGS_MAPPED',
            `${mapped} tag${mapped === 1 ? ' is' : 's are'} mapped for ${before.protocol}; clear their sources before switching to ${protocol}`,
            { count: mapped },
          );
        }
      }
      if (settingsChanged && before.isActive && data.protocolConfig) {
        await assertBusConsistent(tx, { id, plantId: before.plantId, protocol, config: data.protocolConfig });
      }
      await tx.device.update({ where: { id }, data });
      await this.audit.record(
        { action: 'DEVICE_UPDATED', entityType: 'DEVICE', entityId: id, plantId: before.plantId, actorId: actor.id, meta, details: diffFields(before, input) },
        tx,
      );
    });
    this.events.emit('config.changed', { entity: 'DEVICE', id, plantId: before.plantId, deviceId: id });
    return this.get(actor, id);
  }

  /**
   * Issues a new secret to a remote-agent device. The previous secret stops working immediately on the broker and
   * over HTTP. Devices read by the platform have no credentials (409 NOT_REMOTE_AGENT).
   */
  async rotateCredentials(id: string, actor: AuthenticatedUser, meta: RequestMeta): Promise<DeviceWithCredentials> {
    const device = await this.prisma.device.findUnique({ where: { id }, include: { plant: true } });
    if (!device) throw Errors.notFound('Device');
    if (device.collection !== 'REMOTE_AGENT') throw notRemoteAgent(device.code);
    const secret = generateSecret(32);
    const issuedAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      // Conditional on the mode, so a concurrent switch to PLATFORM cannot be undone by this rotation.
      const updated = await tx.device.updateMany({
        where: { id, collection: 'REMOTE_AGENT' },
        data: { secretHash: sha256(secret), credentialsIssuedAt: issuedAt },
      });
      if (updated.count === 0) throw notRemoteAgent(device.code);
      await this.audit.record(
        { action: 'DEVICE_CREDENTIALS_ROTATED', entityType: 'DEVICE', entityId: id, plantId: device.plantId, actorId: actor.id, meta },
        tx,
      );
      await this.provision(() => this.broker.ensureDevice(device.plant.code, device.code, secret));
      // Kick the session that still authenticated with the old secret; a deactivated device stays disabled.
      await this.provision(() => (device.isActive ? this.broker.disconnect(device.code) : this.broker.setEnabled(device.code, false)));
    }, TX_OPTIONS);
    return { device: await this.get(actor, id), credentials: this.credentials(device.plant.code, device.code, secret, issuedAt) };
  }

  /** Deactivation disables (and disconnects) the broker client; telemetry is rejected from then on. */
  async setActive(id: string, isActive: boolean, actor: AuthenticatedUser, meta: RequestMeta): Promise<DeviceDto> {
    const d = await this.prisma.device.findUnique({ where: { id } });
    if (!d) throw Errors.notFound('Device');
    if (d.isActive !== isActive) {
      await this.prisma.$transaction(async (tx) => {
        if (isActive) {
          // Reactivating puts the device back on its bus; it must not clash with devices added meanwhile.
          const parsed = parseProtocolConfig(d.protocol, d.protocolConfig);
          if (parsed.success) await assertBusConsistent(tx, { id, plantId: d.plantId, protocol: d.protocol, config: parsed.data });
        }
        await tx.device.update({ where: { id }, data: { isActive } });
        await this.audit.record(
          { action: isActive ? 'DEVICE_ACTIVATED' : 'DEVICE_DEACTIVATED', entityType: 'DEVICE', entityId: id, plantId: d.plantId, actorId: actor.id, meta },
          tx,
        );
        // Only remote-agent devices have a broker client; the collector drops deactivated devices from its configuration.
        if (d.collection === 'REMOTE_AGENT') await this.provision(() => this.broker.setEnabled(d.code, isActive));
      }, TX_OPTIONS);
      this.events.emit('config.changed', { entity: 'DEVICE', id, plantId: d.plantId, deviceId: id });
    }
    return this.get(actor, id);
  }

  /**
   * Switches who reads the device.
   *  PLATFORM → REMOTE_AGENT: issues credentials and the device's broker client (returned once).
   *  REMOTE_AGENT → PLATFORM: deletes the broker client and role (live sessions are dropped) and the secret.
   * Requesting the current mode is a conflict (409 COLLECTION_UNCHANGED): nothing is issued or revoked.
   */
  async changeCollection(id: string, input: ChangeCollectionInput, actor: AuthenticatedUser, meta: RequestMeta): Promise<DeviceSaveResult> {
    const device = await this.prisma.device.findUnique({ where: { id }, include: { plant: true } });
    if (!device) throw Errors.notFound('Device');
    const target = input.collection;
    const unchanged = () =>
      new AppException(HttpStatus.CONFLICT, 'COLLECTION_UNCHANGED', `Device ${device.code} is already ${target === 'PLATFORM' ? 'read by the platform' : 'served by a remote agent'}`);
    if (device.collection === target) throw unchanged();
    if (target === 'REMOTE_AGENT') assertCodeNotReserved(device.code, this.config);

    const secret = target === 'REMOTE_AGENT' ? generateSecret(32) : null;
    const issuedAt = secret === null ? null : new Date();
    await this.prisma.$transaction(async (tx) => {
      // Conditional on the current mode: of two concurrent switches only one applies.
      const updated = await tx.device.updateMany({
        where: { id, collection: device.collection },
        data: { collection: target, secretHash: secret === null ? null : sha256(secret), credentialsIssuedAt: issuedAt },
      });
      if (updated.count === 0) throw unchanged();
      await this.audit.record(
        {
          action: 'DEVICE_COLLECTION_CHANGED',
          entityType: 'DEVICE',
          entityId: id,
          plantId: device.plantId,
          actorId: actor.id,
          meta,
          details: { code: device.code, from: device.collection, to: target },
        },
        tx,
      );
      if (secret !== null) {
        await this.provision(() => this.broker.ensureDevice(device.plant.code, device.code, secret));
        if (!device.isActive) await this.provision(() => this.broker.setEnabled(device.code, false));
      } else {
        // Deleting the client also disconnects a running agent; its old secret stops working everywhere.
        await this.provision(() => this.broker.removeDevice(device.code));
      }
    }, TX_OPTIONS);
    this.events.emit('config.changed', { entity: 'DEVICE', id, plantId: device.plantId, deviceId: id });
    return {
      device: await this.get(actor, id),
      credentials: secret !== null && issuedAt !== null ? this.credentials(device.plant.code, device.code, secret, issuedAt) : null,
    };
  }

  private credentials(plantCode: string, deviceCode: string, password: string, issuedAt: Date): DeviceCredentials {
    return { username: deviceCode, password, topicPrefix: `${topics.devicePrefix(plantCode, deviceCode)}/`, issuedAt: issuedAt.toISOString() };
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

function notRemoteAgent(code: string): AppException {
  return new AppException(
    HttpStatus.CONFLICT,
    'NOT_REMOTE_AGENT',
    `Device ${code} is read by the platform and has no credentials; switch it to a remote agent to issue some`,
  );
}

/** Values the device reports in heartbeats are surfaced as read-only metadata (prefixed "reported."). */
function reportedAsMetadata(reported: Prisma.JsonValue): Record<string, string> {
  return Object.fromEntries(
    Object.entries(jsonObject(reported))
      .filter(([, v]) => v !== null && v !== undefined)
      .map(([k, v]) => [`reported.${k}`, displayValue(v)]),
  );
}
