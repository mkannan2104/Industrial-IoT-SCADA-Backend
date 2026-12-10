import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { Errors } from '../../../common/http/app-exception.js';
import { IS_PUBLIC } from '../decorators/public.decorator.js';
import { PrincipalService } from '../principal.service.js';
import { TokenService } from '../token.service.js';
import type { AuthenticatedUser } from '../authenticated-user.js';

/** Global guard: every HTTP route requires a valid bearer access token unless marked @Public(). */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly principals: PrincipalService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (ctx.getType() !== 'http') return true;
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;

    const req = ctx.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : null;
    if (!token) throw Errors.unauthorized();

    const claims = this.tokens.verifyAccessToken(token);
    if (!claims) throw Errors.unauthorized('Access token is invalid or expired', 'TOKEN_INVALID');

    const user = await this.principals.load(claims.sub);
    if (!user) throw Errors.unauthorized('Account is not active', 'ACCOUNT_INACTIVE');
    req.user = user;
    return true;
  }
}
