import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { Errors } from '../../common/http/app-exception.js';
import { requestMeta } from '../../common/http/request-context.js';
import { safeEqualHex, sha256 } from '../../common/security/crypto.js';
import { AuditService } from '../audit/audit.service.js';
import { IngestionRegistryService, type GatewayContext } from './ingestion-registry.service.js';

export type GatewayRequest = Request & { gateway?: GatewayContext };

/**
 * Authenticates edge gateways on the HTTP ingestion endpoints with HTTP Basic credentials
 * (username = gateway code, password = provisioned secret). Used by gateways that cannot use MQTT.
 */
@Injectable()
export class GatewayAuthGuard implements CanActivate {
  constructor(
    private readonly registry: IngestionRegistryService,
    private readonly audit: AuditService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<GatewayRequest>();
    const header = req.headers.authorization ?? '';
    if (!header.startsWith('Basic ')) throw Errors.unauthorized('Gateway credentials required', 'GATEWAY_UNAUTHORIZED');
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    const code = sep > 0 ? decoded.slice(0, sep) : '';
    const secret = sep > 0 ? decoded.slice(sep + 1) : '';

    const gateway = code.length <= 64 ? await this.registry.get(code) : null;
    const valid = !!gateway && secret.length > 0 && safeEqualHex(sha256(secret), gateway.secretHash);
    if (!valid) {
      await this.audit.record({
        action: 'GATEWAY_AUTH_FAILED',
        entityType: 'GATEWAY',
        entityId: gateway?.id ?? null,
        plantId: gateway?.plantId ?? null,
        actorLabel: code.slice(0, 64) || null,
        meta: requestMeta(req),
        details: { channel: 'http' },
      });
      throw Errors.unauthorized('Invalid gateway credentials', 'GATEWAY_UNAUTHORIZED');
    }
    req.gateway = gateway;
    return true;
  }
}
