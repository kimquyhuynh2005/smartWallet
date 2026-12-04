import { ConflictException, Controller, Get, HttpCode, Injectable, Module, Post, UseGuards } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CancelSubscriptionOut, PlanInfoOut } from '@smartwallet/shared';
import { z } from 'zod';
import { ApiData, ApiErrors } from '../common/swagger';
import { AuditService } from '../common/audit.service';
import { CurrentUser } from '../common/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../common/jwt-auth.guard';
import { PlanUsageService } from '../common/plan-usage.service';
import { PlansService } from '../common/plans.service';
import { ReportCache } from '../common/report-cache.service';
import { PrismaService } from '../prisma/prisma.service';

// SUB-01: mock checkout, no payment provider. Limits are read from plans.limits on every request.
const CheckoutOut = z.object({ plan: z.literal('PREMIUM'), currentPeriodEnd: z.string().datetime().nullable() });

@Injectable()
export class SubscriptionsService {
  constructor(private prisma: PrismaService, private plans: PlansService, private usage: PlanUsageService, private cache: ReportCache, private audit: AuditService) {}

  /** the subscription that decides the user's plan today (same rule as PlansService.forUser) */
  private effective(userId: string) {
    const now = new Date();
    return this.prisma.subscription.findFirst({
      where: { userId, status: 'ACTIVE', deletedAt: null, OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }] },
      include: { plan: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** BR-01: plan, limits (plans.limits, null = unlimited), current usage and the paid period */
  async me(userId: string) {
    const [plan, sub, wallets, budgets, goals, premium] = await Promise.all([
      this.plans.forUser(userId),
      this.effective(userId),
      this.usage.count(userId, 'max_wallets'),
      this.usage.count(userId, 'max_budgets'),
      this.usage.count(userId, 'max_goals'),
      this.prisma.plan.findUnique({ where: { code: 'PREMIUM' }, select: { priceVnd: true } }),
    ]);
    const paid = sub?.plan.code === 'PREMIUM';
    return {
      plan: plan.code, limits: plan.limits, usage: { wallets, budgets, goals },
      currentPeriodEnd: paid ? sub!.currentPeriodEnd : null, cancelAtPeriodEnd: paid ? sub!.cancelAtPeriodEnd : false,
      premiumPriceVnd: premium?.priceVnd ?? 0n,
    };
  }

  async checkout(userId: string) {
    const premium = await this.prisma.plan.findUniqueOrThrow({ where: { code: 'PREMIUM' } });
    const now = new Date();
    const [, sub] = await this.prisma.$transaction([
      this.prisma.subscription.updateMany({ where: { userId, status: 'ACTIVE' }, data: { status: 'CANCELED' } }),
      this.prisma.subscription.create({
        data: { userId, planId: premium.id, status: 'ACTIVE', currentPeriodStart: now, currentPeriodEnd: new Date(now.getTime() + 30 * 86_400_000), paymentRef: `mock_${randomUUID()}` },
      }),
    ]);
    await this.cache.bump(userId); // history window of reports changes with the plan
    this.audit.record('SUBSCRIPTION_CHECKOUT', userId, { plan: 'PREMIUM' });
    return { plan: 'PREMIUM' as const, currentPeriodEnd: sub.currentPeriodEnd };
  }

  /**
   * BR-06: Premium -> Free at the END of the paid period; nothing is deleted.
   * A Premium without an end date (granted by an admin) is downgraded right away.
   * Calling it twice is a no-op; a Free user gets 409 NOT_PREMIUM.
   */
  async cancel(userId: string) {
    const sub = await this.effective(userId);
    if (!sub || sub.plan.code !== 'PREMIUM') throw new ConflictException({ code: 'NOT_PREMIUM', message: 'There is no Premium subscription to cancel' });
    if (sub.currentPeriodEnd) {
      await this.prisma.subscription.update({ where: { id: sub.id }, data: { cancelAtPeriodEnd: true } });
      this.audit.record('SUBSCRIPTION_CANCELED', userId, { effective: sub.currentPeriodEnd.toISOString() });
      return { plan: 'PREMIUM' as const, currentPeriodEnd: sub.currentPeriodEnd, cancelAtPeriodEnd: true };
    }
    await this.downgradeNow(userId);
    this.audit.record('SUBSCRIPTION_CANCELED', userId, { effective: 'now' });
    return { plan: 'FREE' as const, currentPeriodEnd: null, cancelAtPeriodEnd: false };
  }

  /** ends every active subscription and starts an open-ended Free one (used by cancel and by the admin console) */
  async downgradeNow(userId: string) {
    const free = await this.plans.freePlan();
    await this.prisma.$transaction([
      this.prisma.subscription.updateMany({ where: { userId, status: 'ACTIVE' }, data: { status: 'CANCELED' } }),
      this.prisma.subscription.create({ data: { userId, planId: free.id, status: 'ACTIVE', currentPeriodStart: new Date() } }),
    ]);
    await this.cache.bump(userId);
  }

  /** admin grant: open-ended Premium (no payment, no end date) */
  async grantPremium(userId: string) {
    const premium = await this.prisma.plan.findUniqueOrThrow({ where: { code: 'PREMIUM' } });
    await this.prisma.$transaction([
      this.prisma.subscription.updateMany({ where: { userId, status: 'ACTIVE' }, data: { status: 'CANCELED' } }),
      this.prisma.subscription.create({ data: { userId, planId: premium.id, status: 'ACTIVE', currentPeriodStart: new Date(), paymentRef: 'admin_grant' } }),
    ]);
    await this.cache.bump(userId);
  }
}

@ApiTags('subscriptions')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('subscriptions')
export class SubscriptionsController {
  constructor(private svc: SubscriptionsService) {}

  @Get('me')
  @ApiOperation({ summary: 'BR-01 / SUB-01: my plan, its limits (null = unlimited), current usage and the paid period' })
  @ApiData(PlanInfoOut)
  @ApiErrors(401)
  me(@CurrentUser() u: AuthUser) {
    return this.svc.me(u.id);
  }

  @Post('mock-checkout') @HttpCode(200)
  @ApiOperation({ summary: 'SUB-01: mock checkout, switches to Premium for 30 days (no payment provider)' })
  @ApiData(CheckoutOut)
  @ApiErrors(401)
  checkout(@CurrentUser() u: AuthUser) {
    return this.svc.checkout(u.id);
  }

  @Post('cancel') @HttpCode(200)
  @ApiOperation({ summary: 'BR-06: cancel Premium; it stays active until currentPeriodEnd, then the plan falls back to Free (data kept)' })
  @ApiData(CancelSubscriptionOut)
  @ApiErrors(401, 409)
  cancel(@CurrentUser() u: AuthUser) {
    return this.svc.cancel(u.id);
  }
}

@Module({ controllers: [SubscriptionsController], providers: [SubscriptionsService], exports: [SubscriptionsService] })
export class SubscriptionsModule {}
