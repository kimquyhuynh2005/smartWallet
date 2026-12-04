import { Controller, Delete, Get, HttpCode, Module, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import {
  AdminCategoryOut, AdminCreateCategorySchema, AdminCreateRuleSchema, AdminGrowthOut, AdminGrowthQuerySchema, AdminPlanOut, AdminRuleOut,
  AdminUpdateCategorySchema, AdminUpdatePlanSchema, AdminUpdateUserSchema, AdminUserOut, AdminUsersQuerySchema,
} from '@smartwallet/shared';
import { z } from 'zod';
import { CurrentUser } from '../common/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../common/jwt-auth.guard';
import { Roles, RolesGuard } from '../common/roles.guard';
import { ApiData, ApiErrors, ApiNoContent, ZBody, ZQuery } from '../common/swagger';
import { PrismaService } from '../prisma/prisma.service';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { AdminService } from './admin.service';

// ADM-01: admins see users + aggregate stats ONLY. No endpoint here may expose individual transactions.
const StatsOut = z.object({ users: z.number().int(), premium: z.number().int() });
const IdParam = ApiParam({ name: 'id', format: 'uuid' });

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
@Controller('admin')
export class AdminController {
  constructor(private prisma: PrismaService, private svc: AdminService) {}

  @Get('stats')
  @ApiOperation({ summary: 'ADM-01: aggregate system stats (never individual transactions)' })
  @ApiData(StatsOut)
  @ApiErrors(401, 403)
  async stats() {
    const now = new Date();
    const [users, premium] = await Promise.all([
      this.prisma.user.count({ where: { deletedAt: null } }),
      this.prisma.user.count({ where: { deletedAt: null, subscriptions: { some: { status: 'ACTIVE', deletedAt: null, plan: { code: 'PREMIUM' }, OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }] } } } }),
    ]);
    return { users, premium };
  }

  @Get('stats/growth')
  @ApiOperation({ summary: 'BR-11: users over time, per calendar month (sign-ups, total, Premium at month end)' })
  @ApiData(AdminGrowthOut)
  @ApiErrors(400, 401, 403)
  growth(@ZQuery(AdminGrowthQuerySchema) q: { months: number }) {
    return this.svc.growth(q.months);
  }

  @Get('users')
  @ApiOperation({ summary: 'ADM-01 / BR-10: users (profile fields + plan only), newest first; `q` searches email and name' })
  @ApiData(AdminUserOut, { list: true })
  @ApiErrors(400, 401, 403)
  users(@ZQuery(AdminUsersQuerySchema) q: { q?: string; page: number; limit: number }) {
    return this.svc.users(q);
  }

  @Patch('users/:id')
  @IdParam
  @ApiOperation({ summary: 'BR-10: lock/unlock a user (a lock signs them out everywhere) or change their plan (admin grant = Premium without end date)' })
  @ApiData(AdminUserOut)
  @ApiErrors(400, 401, 403, 404, 409)
  updateUser(@CurrentUser() u: AuthUser, @Param('id') id: string, @ZBody(AdminUpdateUserSchema) dto: any) {
    return this.svc.updateUser(u, id, dto);
  }

  @Get('categories')
  @ApiOperation({ summary: 'BR-12: default categories (user_id NULL) with their number of global keywords' })
  @ApiData(AdminCategoryOut, { array: true })
  @ApiErrors(401, 403)
  categories() {
    return this.svc.categories();
  }

  @Post('categories')
  @ApiOperation({ summary: 'BR-12: add a default category (visible to every user)' })
  @ApiData(AdminCategoryOut, { status: 201 })
  @ApiErrors(400, 401, 403, 409)
  createCategory(@CurrentUser() u: AuthUser, @ZBody(AdminCreateCategorySchema) dto: any) {
    return this.svc.createCategory(u, dto);
  }

  @Patch('categories/:id')
  @IdParam
  @ApiOperation({ summary: 'BR-12: rename / restyle a default category (409 TEMPLATE_CATEGORY: templates use its English name)' })
  @ApiData(AdminCategoryOut)
  @ApiErrors(400, 401, 403, 404, 409)
  updateCategory(@CurrentUser() u: AuthUser, @Param('id') id: string, @ZBody(AdminUpdateCategorySchema) dto: any) {
    return this.svc.updateCategory(u, id, dto);
  }

  @Delete('categories/:id')
  @HttpCode(204)
  @IdParam
  @ApiOperation({ summary: 'BR-12: delete a default category with its budgets and keyword rules; past transactions keep it' })
  @ApiNoContent()
  @ApiErrors(401, 403, 404, 409)
  deleteCategory(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.deleteCategory(u, id);
  }

  @Get('category-rules')
  @ApiOperation({ summary: 'BR-13: global keyword -> category rules (the categorizer reads them on every suggestion)' })
  @ApiData(AdminRuleOut, { array: true })
  @ApiErrors(401, 403)
  rules() {
    return this.svc.rules();
  }

  @Post('category-rules')
  @ApiOperation({ summary: 'BR-13: add a global keyword (stored normalised: lower-case, no diacritics)' })
  @ApiData(AdminRuleOut, { status: 201 })
  @ApiErrors(400, 401, 403, 404, 409, 422)
  createRule(@CurrentUser() u: AuthUser, @ZBody(AdminCreateRuleSchema) dto: any) {
    return this.svc.createRule(u, dto);
  }

  @Delete('category-rules/:id')
  @HttpCode(204)
  @IdParam
  @ApiOperation({ summary: 'BR-13: remove a global keyword' })
  @ApiNoContent()
  @ApiErrors(401, 403, 404)
  deleteRule(@CurrentUser() u: AuthUser, @Param('id') id: string) {
    return this.svc.deleteRule(u, id);
  }

  @Get('plans')
  @ApiOperation({ summary: 'BR-14: plans with their limits (null = unlimited), price and number of users' })
  @ApiData(AdminPlanOut, { array: true })
  @ApiErrors(401, 403)
  plans() {
    return this.svc.plans();
  }

  @Patch('plans/:code')
  @ApiParam({ name: 'code', enum: ['FREE', 'PREMIUM'] })
  @ApiOperation({ summary: 'BR-14 / BR-28: change a plan\'s limits (all four keys) and/or its price; applies to every user at once' })
  @ApiData(AdminPlanOut)
  @ApiErrors(400, 401, 403, 404, 422)
  updatePlan(@CurrentUser() u: AuthUser, @Param('code') code: string, @ZBody(AdminUpdatePlanSchema) dto: any) {
    return this.svc.updatePlan(u, code, dto);
  }
}

@Module({ imports: [SubscriptionsModule], controllers: [AdminController], providers: [AdminService] })
export class AdminModule {}
