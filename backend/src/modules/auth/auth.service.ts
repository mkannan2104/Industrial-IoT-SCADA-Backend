import { Injectable } from '@nestjs/common';
import type { AuthUser, ChangePasswordInput, LoginInput, LoginResponse, UpdateProfileInput } from '@industrix/contracts';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { Errors } from '../../common/http/app-exception.js';
import type { RequestMeta } from '../../common/http/request-context.js';
import { AuditService } from '../audit/audit.service.js';
import { PasswordService } from './password.service.js';
import { PrincipalService } from './principal.service.js';
import { TokenService, type IssuedRefreshToken } from './token.service.js';
import type { AuthenticatedUser } from './authenticated-user.js';

export interface SessionResult {
  response: LoginResponse;
  refresh: IssuedRefreshToken;
}

const INVALID_CREDENTIALS = () => Errors.unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly principals: PrincipalService,
    private readonly audit: AuditService,
  ) {}

  async login(input: LoginInput, meta: RequestMeta): Promise<SessionResult> {
    const user = await this.prisma.user.findUnique({ where: { email: input.email } });
    const valid = await this.passwords.verify(user?.passwordHash ?? null, input.password);

    if (!user || !valid || !user.isActive) {
      await this.audit.record({
        action: 'AUTH_LOGIN_FAILED',
        entityType: 'SESSION',
        entityId: user?.id ?? null,
        actorLabel: input.email,
        meta,
        details: { reason: !user ? 'UNKNOWN_EMAIL' : !valid ? 'BAD_PASSWORD' : 'ACCOUNT_INACTIVE' },
      });
      throw INVALID_CREDENTIALS();
    }

    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    const session = await this.startSession(user.id, meta);
    await this.audit.record({ action: 'AUTH_LOGIN_SUCCEEDED', entityType: 'SESSION', entityId: user.id, actorId: user.id, meta });
    return session;
  }

  async refresh(rawToken: string | undefined, meta: RequestMeta): Promise<SessionResult> {
    if (!rawToken) throw Errors.unauthorized('No session', 'SESSION_INVALID');
    const result = await this.tokens.rotate(rawToken, meta);
    if (!result.ok) {
      if (result.reason === 'REUSED') {
        await this.audit.record({
          action: 'AUTH_REFRESH_REUSE_DETECTED',
          entityType: 'SESSION',
          entityId: result.userId ?? null,
          actorId: result.userId ?? null,
          meta,
          details: { familyId: result.familyId, effect: 'All tokens of the session were revoked' },
        });
      }
      throw Errors.unauthorized('Session expired, please sign in again', 'SESSION_INVALID');
    }
    const user = await this.principals.load(result.userId);
    if (!user) {
      await this.tokens.revokeFamily(result.refresh.familyId);
      throw Errors.unauthorized('Account is not active', 'ACCOUNT_INACTIVE');
    }
    return { response: this.buildResponse(user), refresh: result.refresh };
  }

  async logout(rawToken: string | undefined, meta: RequestMeta): Promise<void> {
    if (!rawToken) return;
    const family = await this.tokens.familyOf(rawToken);
    if (!family) return;
    await this.tokens.revokeFamily(family.familyId);
    await this.audit.record({ action: 'AUTH_LOGOUT', entityType: 'SESSION', entityId: family.userId, actorId: family.userId, meta });
  }

  me(user: AuthenticatedUser): AuthUser {
    return { ...user };
  }

  async updateProfile(user: AuthenticatedUser, input: UpdateProfileInput, meta: RequestMeta): Promise<AuthUser> {
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { fullName: input.fullName } });
      await this.audit.record(
        { action: 'USER_UPDATED', entityType: 'USER', entityId: user.id, actorId: user.id, meta, details: { fullName: { from: user.fullName, to: input.fullName } } },
        tx,
      );
    });
    return { ...user, fullName: input.fullName };
  }

  /** Changes the password and signs out every other session of the user. */
  async changePassword(user: AuthenticatedUser, input: ChangePasswordInput, currentRefresh: string | undefined, meta: RequestMeta): Promise<void> {
    const record = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    if (!(await this.passwords.verify(record.passwordHash, input.currentPassword))) {
      throw Errors.validation('Current password is incorrect', [{ path: 'currentPassword', message: 'Current password is incorrect' }]);
    }
    const passwordHash = await this.passwords.hash(input.newPassword);
    const keep = currentRefresh ? await this.tokens.familyOf(currentRefresh) : null;
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
      await this.audit.record({ action: 'AUTH_PASSWORD_CHANGED', entityType: 'USER', entityId: user.id, actorId: user.id, meta }, tx);
    });
    await this.tokens.revokeAllForUser(user.id, keep?.userId === user.id ? keep.familyId : undefined);
  }

  private async startSession(userId: string, meta: RequestMeta): Promise<SessionResult> {
    const user = await this.principals.load(userId);
    if (!user) throw INVALID_CREDENTIALS();
    const refresh = await this.tokens.issueRefreshToken(userId, meta);
    return { response: this.buildResponse(user), refresh };
  }

  private buildResponse(user: AuthenticatedUser): LoginResponse {
    return { accessToken: this.tokens.signAccessToken(user), expiresIn: this.tokens.accessTtlSeconds, user: { ...user } };
  }
}
