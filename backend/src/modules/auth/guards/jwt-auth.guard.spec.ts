import { Reflector } from '@nestjs/core';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host.js';
import { describe, expect, it, vi } from 'vitest';
import { stub } from '../../../../test/support/doubles.js';
import { AppException } from '../../../common/http/app-exception.js';
import type { AuthenticatedUser } from '../authenticated-user.js';
import { PrincipalService } from '../principal.service.js';
import { TokenService, type AccessClaims } from '../token.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { RolesGuard } from './roles.guard.js';

class TestController {
  handle(): string {
    return 'ok';
  }
}

function ctx(headers: Record<string, string>, opts: { isPublic?: boolean; roles?: string[]; user?: unknown } = {}) {
  const req: Record<string, unknown> = { headers, user: opts.user };
  const reflector = new Reflector();
  vi.spyOn(reflector, 'getAllAndOverride').mockImplementation((key: unknown) =>
    key === 'industrix:isPublic' ? opts.isPublic : key === 'industrix:roles' ? opts.roles : undefined,
  );
  const context = new ExecutionContextHost([req], TestController, TestController.prototype.handle);
  return { req, reflector, context };
}

const status = async (fn: () => unknown) => {
  try {
    await fn();
    return 200;
  } catch (err) {
    return err instanceof AppException ? err.getStatus() : 500;
  }
};

const claims: AccessClaims = { sub: 'u1', role: 'OPERATOR', typ: 'access', exp: 0, iat: 0 };
const principals = (user: AuthenticatedUser | null) => stub(PrincipalService, { load: vi.fn<PrincipalService['load']>().mockResolvedValue(user) });

describe('JwtAuthGuard', () => {
  const user: AuthenticatedUser = { id: 'u1', email: 'u@x.io', fullName: 'U', role: 'OPERATOR', plantIds: ['p1'] };
  const tokens = stub(TokenService, { verifyAccessToken: vi.fn<TokenService['verifyAccessToken']>((t) => (t === 'good' ? claims : null)) });

  it('allows public routes without a token', async () => {
    const { reflector, context } = ctx({}, { isPublic: true });
    const guard = new JwtAuthGuard(reflector, tokens, principals(null));
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('rejects missing, invalid and inactive principals with 401', async () => {
    const cases: Record<string, string>[] = [{}, { authorization: 'Bearer bad' }, { authorization: 'Bearer good' }];
    for (const headers of cases) {
      const { reflector, context } = ctx(headers);
      expect(await status(() => new JwtAuthGuard(reflector, tokens, principals(null)).canActivate(context))).toBe(401);
    }
  });

  it('attaches the freshly loaded principal', async () => {
    const { reflector, context, req } = ctx({ authorization: 'Bearer good' });
    const guard = new JwtAuthGuard(reflector, tokens, principals(user));
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.user).toEqual(user);
  });
});

describe('RolesGuard', () => {
  it('rejects operators on admin-only routes with 403', async () => {
    const { reflector, context } = ctx({}, { roles: ['ADMIN'], user: { role: 'OPERATOR' } });
    expect(await status(() => new RolesGuard(reflector).canActivate(context))).toBe(403);
  });

  it('allows matching roles and routes without role restrictions', async () => {
    const admin = ctx({}, { roles: ['ADMIN'], user: { role: 'ADMIN' } });
    expect(await status(() => new RolesGuard(admin.reflector).canActivate(admin.context))).toBe(200);
    const open = ctx({}, { user: { role: 'OPERATOR' } });
    expect(await status(() => new RolesGuard(open.reflector).canActivate(open.context))).toBe(200);
  });
});
