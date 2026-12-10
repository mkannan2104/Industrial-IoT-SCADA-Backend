import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { AppException } from '../../../common/http/app-exception.js';
import type { PrincipalService } from '../principal.service.js';
import type { TokenService } from '../token.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { RolesGuard } from './roles.guard.js';

function ctx(headers: Record<string, string>, opts: { isPublic?: boolean; roles?: string[]; user?: unknown } = {}) {
  const req: Record<string, unknown> = { headers, user: opts.user };
  const reflector = new Reflector();
  vi.spyOn(reflector, 'getAllAndOverride').mockImplementation((key: unknown) =>
    key === 'industrix:isPublic' ? opts.isPublic : key === 'industrix:roles' ? opts.roles : undefined,
  );
  const context = {
    getType: () => 'http',
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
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

describe('JwtAuthGuard', () => {
  const user = { id: 'u1', email: 'u@x.io', fullName: 'U', role: 'OPERATOR', plantIds: ['p1'] };
  const tokens = { verifyAccessToken: vi.fn((t: string) => (t === 'good' ? { sub: 'u1' } : null)) } as unknown as TokenService;

  it('allows public routes without a token', async () => {
    const { reflector, context } = ctx({}, { isPublic: true });
    const guard = new JwtAuthGuard(reflector, tokens, { load: vi.fn() } as unknown as PrincipalService);
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('rejects missing, invalid and inactive principals with 401', async () => {
    const principals = { load: vi.fn().mockResolvedValue(null) } as unknown as PrincipalService;
    const cases: Record<string, string>[] = [{}, { authorization: 'Bearer bad' }, { authorization: 'Bearer good' }];
    for (const headers of cases) {
      const { reflector, context } = ctx(headers);
      expect(await status(() => new JwtAuthGuard(reflector, tokens, principals).canActivate(context))).toBe(401);
    }
  });

  it('attaches the freshly loaded principal', async () => {
    const { reflector, context, req } = ctx({ authorization: 'Bearer good' });
    const guard = new JwtAuthGuard(reflector, tokens, { load: vi.fn().mockResolvedValue(user) } as unknown as PrincipalService);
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
