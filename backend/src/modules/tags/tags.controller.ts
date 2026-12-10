import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  createTagSchema,
  idParamSchema,
  listTagsQuerySchema,
  updateTagSchema,
  type CreateTagInput,
  type ListTagsQuery,
  type UpdateTagInput,
} from '@industrix/contracts';
import { ReqMeta, type RequestMeta } from '../../common/http/request-context.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import type { AuthenticatedUser } from '../auth/authenticated-user.js';
import { TagsService } from './tags.service.js';

@ApiTags('Tags')
@ApiBearerAuth()
@Controller({ path: 'tags', version: '1' })
export class TagsController {
  constructor(private readonly tags: TagsService) {}

  @Get()
  @ApiOperation({ summary: 'List tags visible to the caller' })
  list(@CurrentUser() user: AuthenticatedUser, @Query({ schema: listTagsQuerySchema }) q: ListTagsQuery) {
    return this.tags.list(user, q);
  }

  @Roles('ADMIN')
  @Post()
  @ApiOperation({ summary: 'Create a tag on a device' })
  async create(@Body({ schema: createTagSchema }) body: CreateTagInput, @CurrentUser() actor: AuthenticatedUser, @ReqMeta() meta: RequestMeta) {
    return { data: await this.tags.create(body, actor, meta) };
  }

  @Get(':id')
  async get(@CurrentUser() user: AuthenticatedUser, @Param('id', { schema: idParamSchema }) id: string) {
    return { data: await this.tags.get(user, id) };
  }

  @Roles('ADMIN')
  @Patch(':id')
  @ApiOperation({ summary: 'Update tag configuration (key, device and data type are immutable)' })
  async update(
    @Param('id', { schema: idParamSchema }) id: string,
    @Body({ schema: updateTagSchema }) body: UpdateTagInput,
    @CurrentUser() actor: AuthenticatedUser,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.tags.update(id, body, actor, meta) };
  }

  @Roles('ADMIN')
  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  async deactivate(@Param('id', { schema: idParamSchema }) id: string, @CurrentUser() actor: AuthenticatedUser, @ReqMeta() meta: RequestMeta) {
    return { data: await this.tags.setActive(id, false, actor, meta) };
  }

  @Roles('ADMIN')
  @Post(':id/activate')
  @HttpCode(HttpStatus.OK)
  async activate(@Param('id', { schema: idParamSchema }) id: string, @CurrentUser() actor: AuthenticatedUser, @ReqMeta() meta: RequestMeta) {
    return { data: await this.tags.setActive(id, true, actor, meta) };
  }
}
