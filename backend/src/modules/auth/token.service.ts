import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Role } from '@industrix/contracts';
import { APP_CONFIG } from '../../config/config.module.js';
import type { AppConfig } from '../../config/app-config.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { generateSecret, sha256 } from '../../common/security/crypto.js';
import type { RequestMeta } from '../../common/http/request-context.js';

export interface AccessClaims {
  sub: string;
  role: Role;
  typ: 'access';
  exp: number;
  iat: number;
}

export interface IssuedRefreshToken {
  id: string;
  token: string;
  familyId: string;
  expiresAt: Date;
}

export type RotateResult =
  | { ok: true; userId: string; refresh: IssuedRefreshToken }
  | { ok: false; reason: 'UNKNOWN' | 'EXPIRED' | 'REUSED'; userId?: string; familyId?: string };

/** Concurrent refreshes (two tabs) inside this window are tolerated instead of treated as theft. */
const REUSE_GRACE_MS = 10_000;

@Injectable()
export class TokenService {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  get accessTtlSeconds(): number {
    return this.config.auth.accessTtlSeconds;
  }

  signAccessToken(user: { id: string; role: Role }): string {
    return this.jwt.sign(
      { sub: user.id, role: user.role, typ: 'access' },
      { expiresIn: this.config.auth.accessTtlSeconds, algorithm: 'HS256' },
    );
  }

  /** Verifies signature, algorithm and expiry. Returns null for any invalid token. */
  verifyAccessToken(token: string): AccessClaims | null {
    try {
      const claims = this.jwt.verify<AccessClaims>(token, { algorithms: ['HS256'] });
      return claims.typ === 'access' && typeof claims.sub === 'string' ? claims : null;
    } catch {
      // Invalid or expired tokens are an expected outcome here, reported to the caller as null.
      return null;
    }
  }

  async issueRefreshToken(userId: string, meta: RequestMeta, familyId: string = randomUUID()): Promise<IssuedRefreshToken> {
    const token = generateSecret(48);
    const expiresAt = new Date(Date.now() + this.config.auth.refreshTtlDays * 86_400_000);
    const row = await this.prisma.refreshToken.create({
      data: { userId, familyId, tokenHash: sha256(token), expiresAt, ipAddress: meta.ipAddress, userAgent: meta.userAgent },
      select: { id: true },
    });
    return { id: row.id, token, familyId, expiresAt };
  }

  /**
   * Single-use rotation. The presented token is atomically claimed (revoked); a new token in the
   * same family is issued. Presenting an already-rotated token outside the grace window is treated
   * as token theft and revokes the whole family.
   */
  async rotate(rawToken: string, meta: RequestMeta): Promise<RotateResult> {
    const now = new Date();
    const record = await this.prisma.refreshToken.findUnique({ where: { tokenHash: sha256(rawToken) } });
    if (!record) return { ok: false, reason: 'UNKNOWN' };
    if (record.expiresAt <= now) return { ok: false, reason: 'EXPIRED', userId: record.userId };

    const claimed = await this.prisma.refreshToken.updateMany({
      where: { id: record.id, revokedAt: null },
      data: { revokedAt: now },
    });
    if (claimed.count === 0) {
      const fresh = await this.prisma.refreshToken.findUnique({ where: { id: record.id } });
      // Revoked moments ago by a concurrent rotation. A logout or a theft response revokes the whole
      // family, which the active-token check below catches.
      const benignRace = !!fresh?.revokedAt && now.getTime() - fresh.revokedAt.getTime() < REUSE_GRACE_MS;
      if (!benignRace) {
        await this.revokeFamily(record.familyId);
        return { ok: false, reason: 'REUSED', userId: record.userId, familyId: record.familyId };
      }
      // Family is still active (the other rotation won); continue the chain from this request too.
      const active = await this.prisma.refreshToken.count({ where: { familyId: record.familyId, revokedAt: null } });
      if (active === 0) return { ok: false, reason: 'REUSED', userId: record.userId, familyId: record.familyId };
    }

    const refresh = await this.issueRefreshToken(record.userId, meta, record.familyId);
    if (claimed.count === 1) {
      await this.prisma.refreshToken.update({ where: { id: record.id }, data: { replacedById: refresh.id } });
    }
    return { ok: true, userId: record.userId, refresh };
  }

  async familyOf(rawToken: string): Promise<{ familyId: string; userId: string } | null> {
    const record = await this.prisma.refreshToken.findUnique({ where: { tokenHash: sha256(rawToken) } });
    return record ? { familyId: record.familyId, userId: record.userId } : null;
  }

  async revokeFamily(familyId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({ where: { familyId, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  /** Revokes every session of a user, optionally keeping one family (the caller's current session). */
  async revokeAllForUser(userId: string, exceptFamilyId?: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null, ...(exceptFamilyId ? { familyId: { not: exceptFamilyId } } : {}) },
      data: { revokedAt: new Date() },
    });
  }
}
