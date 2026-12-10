import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { listAuditQuerySchema, type ListAuditQuery } from '@industrix/contracts';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { AuditService } from './audit.service.js';

@ApiTags('Audit')
@ApiBearerAuth()
@Roles('ADMIN')
@Controller({ path: 'audit-logs', version: '1' })
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @ApiOperation({ summary: 'List audit records (administrators only), newest first' })
  list(@Query({ schema: listAuditQuerySchema }) q: ListAuditQuery) {
    return this.audit.list(q);
  }
}
