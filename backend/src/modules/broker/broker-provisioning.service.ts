import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import mqtt, { type MqttClient } from 'mqtt';
import { topics } from '@industrix/contracts';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/app-config.js';
import { AppException, Errors } from '../../common/http/app-exception.js';
import { sleep } from '../../common/utils/backoff.js';
import {
  DYNSEC_RESPONSE_TOPIC,
  DYNSEC_TOPIC,
  SERVICE_ROLE,
  dynsecResponsesSchema,
  deviceRoleName,
  getClientDataSchema,
  getRoleDataSchema,
  type DynsecAcl,
  type DynsecCommand,
  type DynsecResponse,
} from './dynsec.js';

/**
 * Device role: publish below its own prefix, except the two platform → device topics (connection-test requests
 * and configuration notices): those are denied at a higher priority (a device cannot forge platform messages)
 * and are the only topics the device may subscribe to.
 */
export function deviceAcls(plantCode: string, deviceCode: string): DynsecAcl[] {
  const downlinks = [topics.diagnosticsRequest(plantCode, deviceCode), topics.config(plantCode, deviceCode)];
  return [
    ...downlinks.map((topic): DynsecAcl => ({ acltype: 'publishClientSend', topic, priority: 10, allow: false })),
    { acltype: 'publishClientSend', topic: `${topics.devicePrefix(plantCode, deviceCode)}/#`, priority: 0, allow: true },
    ...downlinks.map((topic): DynsecAcl => ({ acltype: 'subscribePattern', topic, priority: 0, allow: true })),
  ];
}

/** The backend may publish connection-test requests and configuration notices to any device, nothing else outside $CONTROL. */
export const SERVICE_ACLS: DynsecAcl[] = [
  { acltype: 'publishClientSend', topic: topics.diagnosticsRequest('+', '+'), priority: 0, allow: true },
  { acltype: 'publishClientSend', topic: topics.config('+', '+'), priority: 0, allow: true },
];

const COMMAND_TIMEOUT_MS = 5_000;
const CONNECT_WAIT_MS = 3_000;
const MAX_PENDING = 256;
const RESPONSIVE_ATTEMPTS = 10;
const RESPONSIVE_PROBE_MS = 1_000;

export class BrokerCommandError extends Error {
  constructor(
    readonly command: string,
    readonly brokerError: string,
  ) {
    super(`Broker rejected ${command}: ${brokerError}`);
  }
}

/**
 * Provisions device identities on the broker. Each device gets an MQTT client (username = device code)
 * bound to its own role, which may only publish below `industrix/v1/{plantCode}/{deviceCode}/`.
 * The broker therefore authenticates every device and enforces its topic namespace.
 */
@Injectable()
export class BrokerProvisioningService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BrokerProvisioningService.name);
  private client: MqttClient | null = null;
  private readonly pending = new Map<string, { resolve: (r: DynsecResponse) => void; timer: NodeJS.Timeout }>();
  /** Devices whose role is known to carry the current ACL set (avoids repeated role reads). */
  private readonly verifiedDeviceRoles = new Set<string>();
  private serviceRoleReady: Promise<void> | null = null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  onModuleInit(): void {
    const client = mqtt.connect(this.config.mqtt.url, {
      clientId: `${this.config.mqtt.clientId}-admin`,
      username: this.config.mqtt.username,
      password: this.config.mqtt.password,
      clean: true,
      reconnectPeriod: 2_000,
      connectTimeout: 5_000,
      protocolVersion: 5,
    });
    client.on('connect', () => {
      this.logger.log('Provisioning connection to broker established');
      client.subscribe(DYNSEC_RESPONSE_TOPIC, { qos: 1 }, (err) => {
        if (err) this.logger.error({ err }, 'Failed to subscribe to dynamic-security responses');
      });
    });
    client.on('error', (err) => this.logger.warn({ err: err.message }, 'Provisioning connection error'));
    client.on('offline', () => this.logger.warn('Provisioning connection offline'));
    client.on('message', (topic, payload) => {
      if (topic === DYNSEC_RESPONSE_TOPIC) this.handleResponses(payload);
    });
    this.client = client;
  }

  async onModuleDestroy(): Promise<void> {
    for (const [, p] of this.pending) clearTimeout(p.timer);
    this.pending.clear();
    await this.client?.endAsync(true);
  }

  get connected(): boolean {
    return this.client?.connected ?? false;
  }

  /** Creates (or repairs) the device's broker client and role. Idempotent. */
  async ensureDevice(plantCode: string, deviceCode: string, password: string): Promise<void> {
    const rolename = deviceRoleName(deviceCode);
    await this.ensureRole(rolename, `INDUSTRIX device ${deviceCode}`, deviceAcls(plantCode, deviceCode));
    this.verifiedDeviceRoles.add(deviceCode);
    const created = await this.run(
      { command: 'createClient', username: deviceCode, password, textname: `INDUSTRIX device ${deviceCode}`, roles: [{ rolename, priority: 0 }] },
      ['Client already exists'],
    );
    if (created.error) {
      // Repair an existing client: reset password and role list in one command, then make sure it is enabled.
      await this.run({ command: 'modifyClient', username: deviceCode, password, roles: [{ rolename, priority: 0 }] });
      await this.run({ command: 'enableClient', username: deviceCode });
    }
  }

  /** Adds ACLs that roles created by older versions lack (downlink subscriptions). Cached per device. */
  async ensureDeviceAccess(plantCode: string, deviceCode: string): Promise<void> {
    if (this.verifiedDeviceRoles.has(deviceCode)) return;
    await this.ensureRole(deviceRoleName(deviceCode), `INDUSTRIX device ${deviceCode}`, deviceAcls(plantCode, deviceCode));
    this.verifiedDeviceRoles.add(deviceCode);
  }

  /** Publishes a platform → device message (QoS 1) with the service account. */
  async publish(topic: string, payload: unknown, opts: { retain?: boolean } = {}): Promise<void> {
    await this.waitForConnection(CONNECT_WAIT_MS);
    const client = this.client;
    if (!client?.connected) throw Errors.serviceUnavailable('BROKER_UNAVAILABLE', 'The MQTT broker is not reachable; try again shortly');
    await this.serviceRole();
    try {
      await client.publishAsync(topic, JSON.stringify(payload), { qos: 1, retain: opts.retain ?? false });
    } catch (err) {
      this.logger.error({ err, topic }, 'Publishing to the broker failed');
      throw Errors.serviceUnavailable('BROKER_UNAVAILABLE', 'Could not deliver the request to the broker');
    }
  }

  /**
   * Resolves once the service account holds its role. Granting the role makes the broker reconnect the service
   * account's sessions, which would drop dynamic-security commands in flight, so every provisioning command waits
   * for it first (it is a no-op after the first success).
   */
  private serviceRole(): Promise<void> {
    return (this.serviceRoleReady ??= this.ensureServiceRole().catch((err: unknown) => {
      this.serviceRoleReady = null;
      throw err;
    }));
  }

  /** Grants the backend service account the right to publish test requests (once per broker). */
  private async ensureServiceRole(): Promise<void> {
    await this.ensureRole(SERVICE_ROLE, 'INDUSTRIX backend: connection-test requests and configuration notices', SERVICE_ACLS, false);
    const username = this.config.mqtt.username;
    const res = await this.run({ command: 'getClient', username }, [], false);
    const client = getClientDataSchema.parse(res.data).client;
    if (client.roles.some((r) => r.rolename === SERVICE_ROLE)) return;
    // Changing the service account's roles makes the broker reconnect its sessions once; both connections recover.
    const roles = [...client.roles.map((r) => ({ rolename: r.rolename, priority: r.priority ?? 0 })), { rolename: SERVICE_ROLE, priority: 0 }];
    await this.run({ command: 'modifyClient', username, roles }, [], false);
    this.logger.log(`Granted role ${SERVICE_ROLE} to the service account`);
    await this.waitUntilResponsive(username);
  }

  /**
   * The broker drops and re-establishes the service account's sessions after its roles change. A command sent into
   * that gap is lost, so wait until the provisioning session answers a read again before anything else is sent.
   */
  private async waitUntilResponsive(username: string): Promise<void> {
    for (let attempt = 1; attempt <= RESPONSIVE_ATTEMPTS; attempt++) {
      await this.waitForConnection(CONNECT_WAIT_MS);
      try {
        await this.send({ command: 'getClient', username }, RESPONSIVE_PROBE_MS);
        return;
      } catch (err) {
        if (!(err instanceof AppException) || err.code !== 'BROKER_TIMEOUT') throw err;
        this.logger.warn(`Provisioning session not answering yet (attempt ${attempt}/${RESPONSIVE_ATTEMPTS})`);
      }
    }
    throw Errors.serviceUnavailable('BROKER_TIMEOUT', 'The broker did not resume answering after the service role was granted');
  }

  /** Creates the role with the given ACLs, or adds whichever ACLs an existing role lacks. */
  private async ensureRole(rolename: string, textdescription: string, acls: DynsecAcl[], gated = true): Promise<void> {
    const created = await this.run({ command: 'createRole', rolename, textdescription, acls }, ['Role already exists'], gated);
    if (!created.error) return;
    const existing = getRoleDataSchema.parse((await this.run({ command: 'getRole', rolename }, [], gated)).data).role.acls;
    for (const acl of acls) {
      const present = existing.some((e) => e.acltype === acl.acltype && e.topic === acl.topic && e.allow === acl.allow);
      if (!present) await this.run({ command: 'addRoleACL', rolename, ...acl }, ['ACL with this topic already exists'], gated);
    }
  }

  async setPassword(deviceCode: string, password: string): Promise<void> {
    await this.run({ command: 'setClientPassword', username: deviceCode, password });
  }

  /** Disabling also disconnects the device if it is connected. */
  async setEnabled(deviceCode: string, enabled: boolean): Promise<void> {
    await this.run({ command: enabled ? 'enableClient' : 'disableClient', username: deviceCode });
  }

  /** Drops the device's current broker session (disable, then enable again) so the old credentials stop being used. */
  async disconnect(deviceCode: string): Promise<void> {
    await this.run({ command: 'disableClient', username: deviceCode });
    await this.run({ command: 'enableClient', username: deviceCode });
  }

  /** `gated` commands wait for the service account's role first; only the commands that grant it run ungated. */
  private async run(cmd: DynsecCommand, tolerated: string[] = [], gated = true): Promise<DynsecResponse> {
    if (gated) await this.serviceRole();
    const res = await this.send(cmd);
    if (res.error && !tolerated.some((t) => res.error?.includes(t))) {
      throw new BrokerCommandError(cmd.command, res.error);
    }
    return res;
  }

  /** Waits briefly for the provisioning connection (e.g. right after start-up or a broker restart). */
  private async waitForConnection(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!this.client?.connected && Date.now() < deadline) await sleep(100);
  }

  private async send(cmd: DynsecCommand, timeoutMs = COMMAND_TIMEOUT_MS): Promise<DynsecResponse> {
    await this.waitForConnection(CONNECT_WAIT_MS);
    const client = this.client;
    if (!client?.connected) {
      throw Errors.serviceUnavailable('BROKER_UNAVAILABLE', 'The MQTT broker is not reachable; try again shortly');
    }
    if (this.pending.size >= MAX_PENDING) {
      throw Errors.serviceUnavailable('BROKER_BUSY', 'Too many pending broker operations');
    }
    const correlationData = randomUUID();
    return new Promise<DynsecResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(correlationData);
        reject(Errors.serviceUnavailable('BROKER_TIMEOUT', `Broker did not answer ${cmd.command} in time`));
      }, timeoutMs);
      this.pending.set(correlationData, { resolve, timer });
      client.publish(DYNSEC_TOPIC, JSON.stringify({ commands: [{ ...cmd, correlationData }] }), { qos: 1 }, (err) => {
        if (!err) return;
        clearTimeout(timer);
        this.pending.delete(correlationData);
        reject(Errors.serviceUnavailable('BROKER_UNAVAILABLE', `Failed to send ${cmd.command} to the broker`));
      });
    });
  }

  private handleResponses(payload: Buffer): void {
    let raw: unknown;
    try {
      raw = JSON.parse(payload.toString('utf8'));
    } catch (err) {
      this.logger.error({ err }, 'Unparseable dynamic-security response');
      return;
    }
    const parsed = dynsecResponsesSchema.safeParse(raw);
    if (!parsed.success) {
      this.logger.error({ issues: parsed.error.issues.slice(0, 3) }, 'Unexpected dynamic-security response shape');
      return;
    }
    for (const r of parsed.data.responses) {
      const p = r.correlationData ? this.pending.get(r.correlationData) : undefined;
      if (!p) continue;
      clearTimeout(p.timer);
      this.pending.delete(r.correlationData!);
      p.resolve(r);
    }
  }
}
