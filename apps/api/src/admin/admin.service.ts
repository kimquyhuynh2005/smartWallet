import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { BUDGET_TEMPLATES, normalizeText, PlanLimits, VN_UTC_OFFSET_HOURS } from '@smartwallet/shared';
import { AuditService } from '../common/audit.service';
import type { AuthUser } from '../common/jwt-auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.module';

const VN_MS = VN_UTC_OFFSET_HOURS * 3_600_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** system categories the budget templates refer to by English name (BUD-02): renaming or deleting them would break the templates */
const TEMPLATE_CATEGORIES = new Set(Object.values(BUDGET_TEMPLATES).flatMap((groups) => groups.flatMap((g) => g.categories)));

const notFound = (what = 'Resource') => new NotFoundException({ code: 'NOT_FOUND', message: `${what} not found` });
const activeSub = (now: Date): Prisma.SubscriptionWhereInput => ({ status: 'ACTIVE', deletedAt: null, OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }] });

/**
 * ADM-01 (BR-10..14). Admins manage users, plans, default categories and global keywords.
 * NOTHING here reads or returns transaction rows; the only transaction figure an admin can see is a count.
 */
@Injectable()
export class AdminService {
  constructor(private prisma: PrismaService, private subscriptions: SubscriptionsService, private audit: AuditService) {}

  // ---------------- users (BR-10, BR-27) ----------------
  private async presentUsers(ids: string[]) {
    const now = new Date();
    const rows = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: {
        id: true, email: true, fullName: true, role: true, status: true, createdAt: true,
        subscriptions: { where: activeSub(now), orderBy: { createdAt: 'desc' }, take: 1, select: { plan: { select: { code: true } } } },
      },
    });
    const byId = new Map(rows.map(({ subscriptions, ...u }) => [u.id, { ...u, plan: subscriptions[0]?.plan.code ?? ('FREE' as const) }]));
    return ids.map((id) => byId.get(id)!).filter(Boolean);
  }

  async users(q: { q?: string; page: number; limit: number }) {
    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      ...(q.q ? { OR: [{ email: { contains: q.q, mode: 'insensitive' } }, { fullName: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (q.page - 1) * q.limit, take: q.limit, select: { id: true } }),
      this.prisma.user.count({ where }),
    ]);
    return { items: await this.presentUsers(rows.map((r) => r.id)), meta: { page: q.page, limit: q.limit, total } };
  }

  /** BR-10: lock/unlock and change plan. An admin cannot change themselves or another admin here. */
  async updateUser(admin: AuthUser, id: string, dto: { status?: 'ACTIVE' | 'LOCKED'; plan?: 'FREE' | 'PREMIUM' }) {
    if (!UUID.test(id)) throw notFound('User');
    const u = await this.prisma.user.findFirst({ where: { id, deletedAt: null } });
    if (!u) throw notFound('User');
    if (u.id === admin.id) throw new ConflictException({ code: 'CANNOT_MODIFY_SELF', message: 'You cannot change your own account here' });
    if (u.role === 'ADMIN') throw new ConflictException({ code: 'CANNOT_MODIFY_ADMIN', message: 'Admin accounts cannot be changed here' });

    if (dto.status && dto.status !== u.status) {
      const now = new Date();
      await this.prisma.$transaction([
        this.prisma.user.update({ where: { id }, data: { status: dto.status } }),
        // a lock ends every session at once (JwtAuthGuard re-reads the status on every request, refresh refuses LOCKED users)
        ...(dto.status === 'LOCKED' ? [this.prisma.refreshToken.updateMany({ where: { userId: id, revokedAt: null, deletedAt: null }, data: { revokedAt: now, deletedAt: now } })] : []),
      ]);
      this.audit.record(dto.status === 'LOCKED' ? 'ADMIN_USER_LOCKED' : 'ADMIN_USER_UNLOCKED', admin.id, { userId: id });
    }
    if (dto.plan) {
      const [current] = await this.presentUsers([id]);
      if (current.plan !== dto.plan) {
        if (dto.plan === 'PREMIUM') await this.subscriptions.grantPremium(id);
        else await this.subscriptions.downgradeNow(id);
        this.audit.record('ADMIN_USER_PLAN_CHANGED', admin.id, { userId: id, plan: dto.plan });
      }
    }
    return (await this.presentUsers([id]))[0];
  }

  // ---------------- stats (BR-11) ----------------
  /** BR-11: per calendar month (Vietnam time), oldest first: sign-ups, users at month end, Premium users at month end */
  async growth(months: number, now = new Date()) {
    const local = new Date(now.getTime() + VN_MS);
    const starts = Array.from({ length: months + 1 }, (_, i) => new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - (months - 1) + i, 1) - VN_MS));
    const end = starts[months];
    const [users, subs] = await Promise.all([
      this.prisma.user.findMany({ where: { deletedAt: null, role: 'USER', createdAt: { lt: end } }, select: { createdAt: true } }),
      this.prisma.subscription.findMany({
        where: { plan: { code: 'PREMIUM' }, deletedAt: null, user: { deletedAt: null }, currentPeriodStart: { lt: end } },
        select: { userId: true, status: true, currentPeriodStart: true, currentPeriodEnd: true, updatedAt: true },
      }),
    ]);
    const points = starts.slice(0, months).map((from, i) => {
      const to = starts[i + 1];
      const asOf = to < now ? to : now;
      // Premium at the end of the month: started before, not yet expired, and not canceled before then (a cancel is the row's last update)
      const premium = new Set(
        subs
          .filter((s) => s.currentPeriodStart < asOf && (!s.currentPeriodEnd || s.currentPeriodEnd > asOf) && (s.status === 'ACTIVE' || s.updatedAt > asOf))
          .map((s) => s.userId),
      ).size;
      const local = new Date(from.getTime() + VN_MS);
      return {
        period: `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, '0')}`,
        newUsers: users.filter((u) => u.createdAt >= from && u.createdAt < to).length,
        totalUsers: users.filter((u) => u.createdAt < to).length,
        premium,
      };
    });
    return { months, points };
  }

  // ---------------- default categories (BR-12) ----------------
  private async systemCategory(id: string) {
    if (!UUID.test(id)) throw notFound('Category');
    const c = await this.prisma.category.findFirst({ where: { id, userId: null, deletedAt: null } });
    if (!c) throw notFound('Category');
    return c;
  }

  private async presentCategories(where: Prisma.CategoryWhereInput) {
    const rows = await this.prisma.category.findMany({
      where: { userId: null, deletedAt: null, ...where },
      orderBy: [{ type: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, nameVi: true, nameEn: true, type: true, icon: true, color: true, _count: { select: { rules: { where: { userId: null, deletedAt: null } } } } },
    });
    return rows.map(({ _count, ...c }) => ({ ...c, keywordCount: _count.rules }));
  }

  categories() {
    return this.presentCategories({});
  }

  async createCategory(admin: AuthUser, dto: { nameVi: string; nameEn: string; type: 'INCOME' | 'EXPENSE'; icon?: string | null; color?: string | null }) {
    await this.assertNameFree(dto.type, dto.nameEn);
    const c = await this.prisma.category.create({ data: { userId: null, nameVi: dto.nameVi, nameEn: dto.nameEn, type: dto.type, icon: dto.icon ?? 'tag', color: dto.color ?? '#64748B' } });
    this.audit.record('ADMIN_CATEGORY_CREATED', admin.id, { categoryId: c.id });
    return (await this.presentCategories({ id: c.id }))[0];
  }

  async updateCategory(admin: AuthUser, id: string, dto: { nameVi?: string; nameEn?: string; icon?: string | null; color?: string | null }) {
    const c = await this.systemCategory(id);
    if (dto.nameEn !== undefined && dto.nameEn !== c.nameEn) {
      if (c.type === 'EXPENSE' && TEMPLATE_CATEGORIES.has(c.nameEn)) throw this.templateCategory(c.nameEn);
      await this.assertNameFree(c.type, dto.nameEn);
    }
    await this.prisma.category.update({ where: { id }, data: dto });
    this.audit.record('ADMIN_CATEGORY_UPDATED', admin.id, { categoryId: id });
    return (await this.presentCategories({ id }))[0];
  }

  /**
   * Same rule as a user deleting their own category (CAT-02): the default disappears from every picker, the budgets and keyword rules
   * that point at it (any user's) go with it, and past transactions keep their category id.
   */
  async deleteCategory(admin: AuthUser, id: string) {
    const c = await this.systemCategory(id);
    if (c.type === 'EXPENSE' && TEMPLATE_CATEGORIES.has(c.nameEn)) throw this.templateCategory(c.nameEn);
    await this.prisma.$transaction(async (tx) => {
      const ids = [id, ...(await tx.category.findMany({ where: { parentId: id, deletedAt: null }, select: { id: true } })).map((x) => x.id)];
      const now = new Date();
      await tx.category.updateMany({ where: { id: { in: ids } }, data: { deletedAt: now } });
      await tx.budget.updateMany({ where: { categoryId: { in: ids }, deletedAt: null }, data: { deletedAt: now } });
      await tx.categoryRule.updateMany({ where: { categoryId: { in: ids }, deletedAt: null }, data: { deletedAt: now } });
    });
    this.audit.record('ADMIN_CATEGORY_DELETED', admin.id, { categoryId: id });
  }

  private async assertNameFree(type: 'INCOME' | 'EXPENSE', nameEn: string) {
    const clash = await this.prisma.category.findFirst({ where: { userId: null, deletedAt: null, type, nameEn: { equals: nameEn, mode: 'insensitive' } } });
    if (clash) throw new ConflictException({ code: 'CATEGORY_EXISTS', message: 'A default category with this name already exists' });
  }

  private templateCategory(nameEn: string) {
    return new ConflictException({ code: 'TEMPLATE_CATEGORY', message: 'Budget templates use this category; it cannot be renamed (English name) or deleted', details: { nameEn } });
  }

  // ---------------- global keywords (BR-13) ----------------
  async rules() {
    return this.prisma.categoryRule.findMany({
      where: { userId: null, deletedAt: null, category: { deletedAt: null } },
      orderBy: [{ keyword: 'asc' }],
      select: { id: true, keyword: true, categoryId: true, weight: true },
    });
  }

  /** keywords are stored normalised (lower-case, no diacritics), exactly how the categorizer tokenises notes */
  async createRule(admin: AuthUser, dto: { keyword: string; categoryId: string; weight: number }) {
    await this.systemCategory(dto.categoryId);
    const keyword = normalizeText(dto.keyword);
    if (keyword.length < 2) throw new UnprocessableEntityException({ code: 'KEYWORD_TOO_SHORT', message: 'Keyword is too short once normalised' });
    if (await this.prisma.categoryRule.findFirst({ where: { userId: null, keyword, deletedAt: null } })) {
      throw new ConflictException({ code: 'RULE_EXISTS', message: 'This keyword already maps to a category' });
    }
    const r = await this.prisma.categoryRule.create({ data: { userId: null, keyword, categoryId: dto.categoryId, weight: dto.weight }, select: { id: true, keyword: true, categoryId: true, weight: true } });
    this.audit.record('ADMIN_RULE_CREATED', admin.id, { ruleId: r.id, keyword });
    return r;
  }

  async deleteRule(admin: AuthUser, id: string) {
    if (!UUID.test(id)) throw notFound('Rule');
    const r = await this.prisma.categoryRule.updateMany({ where: { id, userId: null, deletedAt: null }, data: { deletedAt: new Date() } });
    if (!r.count) throw notFound('Rule');
    this.audit.record('ADMIN_RULE_DELETED', admin.id, { ruleId: id });
  }

  // ---------------- plans (BR-14, BR-28) ----------------
  private async planUsers(now = new Date()) {
    const [users, premium] = await Promise.all([
      this.prisma.user.count({ where: { deletedAt: null, role: 'USER' } }),
      this.prisma.user.count({ where: { deletedAt: null, role: 'USER', subscriptions: { some: { ...activeSub(now), plan: { code: 'PREMIUM' } } } } }),
    ]);
    return { FREE: users - premium, PREMIUM: premium };
  }

  async plans() {
    const [rows, counts] = await Promise.all([this.prisma.plan.findMany({ orderBy: { priceVnd: 'asc' } }), this.planUsers()]);
    return rows.map((p) => ({ code: p.code, name: p.name, priceVnd: p.priceVnd, limits: p.limits as unknown as PlanLimits, users: counts[p.code] }));
  }

  /** plan limits are data: every request reads plans.limits, so the change applies to every user at once */
  async updatePlan(admin: AuthUser, code: string, dto: { limits?: PlanLimits; priceVnd?: number }) {
    if (code !== 'FREE' && code !== 'PREMIUM') throw notFound('Plan');
    if (code === 'FREE' && dto.priceVnd) throw new UnprocessableEntityException({ code: 'FREE_PLAN_PRICE', message: 'The Free plan has no price' });
    await this.prisma.plan.update({
      where: { code },
      data: { ...(dto.limits ? { limits: dto.limits as unknown as Prisma.InputJsonValue } : {}), ...(dto.priceVnd !== undefined ? { priceVnd: BigInt(dto.priceVnd) } : {}) },
    });
    this.audit.record('ADMIN_PLAN_UPDATED', admin.id, { code, ...dto });
    return (await this.plans()).find((p) => p.code === code)!;
  }
}
