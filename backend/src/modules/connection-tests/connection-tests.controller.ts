import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  idParamSchema,
  listConnectionTestsQuerySchema,
  startConnectionTestSchema,
  type ListConnectionTestsQuery,
  type StartConnectionTestInput,
} from '@industrix/contracts';
import { ReqMeta, type RequestMeta } from '../../common/http/request-context.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { ConnectionTestsService } from './connection-tests.service.js';

@ApiTags('Connection tests')
@ApiBearerAuth()
@Controller({ path: 'connection-tests', version: '1' })
export class ConnectionTestsController {
  constructor(private readonly tests: ConnectionTestsService) {}

  @Roles('ADMIN')
  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary:
      'Ask the gateway to test the connection to a device (saved device, or unsaved settings). Runs on the gateway; progress arrives via GET or the connection-test:update socket event.',
  })
  async start(@CurrentUser() user: AuthenticatedUser, @Body({ schema: startConnectionTestSchema }) body: StartConnectionTestInput, @ReqMeta() meta: RequestMeta) {
    return { data: await this.tests.start(body, user, meta) };
  }

  @Get()
  @ApiOperation({ summary: 'Recent connection tests, newest first (filter by device or gateway)' })
  async list(@CurrentUser() user: AuthenticatedUser, @Query({ schema: listConnectionTestsQuerySchema }) q: ListConnectionTestsQuery) {
    return { data: await this.tests.list(user, q) };
  }

  @Get(':id')
  @ApiOperation({ summary: 'One connection test with its steps and result' })
  async get(@CurrentUser() user: AuthenticatedUser, @Param('id', { schema: idParamSchema }) id: string) {
    return { data: await this.tests.get(user, id) };
  }
}
