import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { Errors } from '../../common/http/app-exception.js';
import { requestMeta } from '../../common/http/request-context.js';
import { safeEqualHex, sha256 } from '../../common/security/crypto.js';
import { AuditService } from '../audit/audit.service.js';
import { IngestionRegistryService, type DeviceContext } from './ingestion-registry.service.js';

export type DeviceRequest = Request & { device?: DeviceContext };

/**
 * Authenticates devices on the HTTP endpoints (ingestion, configuration download) with HTTP Basic credentials
 * (username = device code, password = provisioned secret). Used by devices that cannot use MQTT.
 */
@Injectable()
export class DeviceAuthGuard implements CanActivate {
  constructor(
    private readonly registry: IngestionRegistryService,
    private readonly audit: AuditService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<DeviceRequest>();
    const header = req.headers.authorization ?? '';
    if (!header.startsWith('Basic ')) throw Errors.unauthorized('Device credentials required', 'DEVICE_UNAUTHORIZED');
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    const code = sep > 0 ? decoded.slice(0, sep) : '';
    const secret = sep > 0 ? decoded.slice(sep + 1) : '';

    const device = code.length <= 64 ? await this.registry.get(code) : null;
    const valid = !!device && secret.length > 0 && safeEqualHex(sha256(secret), device.secretHash);
    if (!valid) {
      await this.audit.record({
        action: 'DEVICE_AUTH_FAILED',
        entityType: 'DEVICE',
        entityId: device?.id ?? null,
        plantId: device?.plantId ?? null,
        actorLabel: code.slice(0, 64) || null,
        meta: requestMeta(req),
        details: { channel: 'http' },
      });
      throw Errors.unauthorized('Invalid device credentials', 'DEVICE_UNAUTHORIZED');
    }
    req.device = device;
    return true;
  }
}
