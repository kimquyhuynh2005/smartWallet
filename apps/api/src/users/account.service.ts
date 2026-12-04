import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { BCRYPT_COST } from '../auth/auth.service';
import { AuditService } from '../common/audit.service';
import type { AuthUser } from '../common/jwt-auth.guard';
import { RedisService } from '../common/redis.service';
import { PrismaService } from '../prisma/prisma.service';

/** "Chrome on Windows" from a User-Agent header; good enough for a session list, not for analytics. */
export function describeDevice(ua: string | null | undefined): string {
  if (!ua) return 'Unknown device';
  const browser =
    /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl|node|axios|undici|supertest/i.test(ua) ? 'API client' : 'Browser';
  const os =
    /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : null;
  return os ? `${browser} on ${os}` : browser;
}

/**
 * BR-04 change password + BR-05 sessions.
 * A session = one live refresh token (rotation revokes the old row and creates a new one, so each live session has exactly one row).
 * Sessions revoked here get deleted_at as well as revoked_at: a later replay of that token is then simply unknown (401)
 * and does NOT trigger the "refresh token reuse" family revocation, which would also log out the current device.
 */
@Injectable()
export class AccountService {
  constructor(private prisma: PrismaService, private redis: RedisService, private audit: AuditService) {}

  async changePassword(user: AuthUser, dto: { currentPassword: string; newPassword: string }) {
    const u = await this.prisma.user.findFirstOrThrow({ where: { id: user.id, deletedAt: null } });
    if (!u.passwordHash) throw new ConflictException({ code: 'NO_PASSWORD', message: 'This account signs in with Google; use "forgot password" to set one' });
    if (!(await bcrypt.compare(dto.currentPassword, u.passwordHash))) {
      this.audit.record('PASSWORD_CHANGE_FAILED', user.id);
      throw new BadRequestException({ code: 'WRONG_PASSWORD', message: 'Current password is incorrect' });
    }
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash(dto.newPassword, BCRYPT_COST) } }),
      // every other session ends; this one stays (sid from the access token)
      this.prisma.refreshToken.updateMany({ where: { userId: user.id, revokedAt: null, deletedAt: null, ...(user.sid ? { id: { not: user.sid } } : {}) }, data: { revokedAt: now, deletedAt: now } }),
    ]);
    await this.redis.client.del(`auth:fail:${user.id}`, `auth:lock:${user.id}`);
    this.audit.record('PASSWORD_CHANGED', user.id, { via: 'settings' });
  }

  async sessions(user: AuthUser) {
    const rows = await this.prisma.refreshToken.findMany({
      where: { userId: user.id, revokedAt: null, deletedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, userAgent: true, createdAt: true },
    });
    const list = rows.map((r) => ({ id: r.id, device: describeDevice(r.userAgent), place: '', lastActiveAt: r.createdAt, current: r.id === user.sid }));
    return [...list.filter((s) => s.current), ...list.filter((s) => !s.current)]; // current first
  }

  async revoke(user: AuthUser, id: string) {
    if (id === user.sid) throw new ConflictException({ code: 'CURRENT_SESSION', message: 'Use log out for the current session' });
    const now = new Date();
    const r = await this.prisma.refreshToken.updateMany({ where: { id, userId: user.id, revokedAt: null, deletedAt: null }, data: { revokedAt: now, deletedAt: now } });
    if (!r.count) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Session not found' });
    this.audit.record('SESSION_REVOKED', user.id, { session: id });
  }

  async revokeOthers(user: AuthUser) {
    const now = new Date();
    const r = await this.prisma.refreshToken.updateMany({
      where: { userId: user.id, revokedAt: null, deletedAt: null, ...(user.sid ? { id: { not: user.sid } } : {}) },
      data: { revokedAt: now, deletedAt: now },
    });
    this.audit.record('SESSIONS_REVOKED', user.id, { count: r.count });
  }
}
