import { Controller, Delete, Get, HttpCode, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { BudgetOut, ChangePasswordSchema, DeleteAccountSchema, OnboardingSchema, SessionOut, UpdateProfileSchema, WalletOut } from '@smartwallet/shared';
import { z } from 'zod';
import { CurrentUser } from '../common/current-user.decorator';
import { AuthUser, JwtAuthGuard } from '../common/jwt-auth.guard';
import { ApiData, ApiErrors, ApiNoContent, ZBody } from '../common/swagger';
import { AccountService } from './account.service';
import { UsersService } from './users.service';

const dt = z.string().datetime();
const MeOut = z.object({
  id: z.string().uuid(), email: z.string(), fullName: z.string(), avatarUrl: z.string().nullable(), role: z.enum(['USER', 'ADMIN']), status: z.enum(['ACTIVE', 'LOCKED']),
  locale: z.string(), currency: z.string(), monthStartDay: z.number().int(), emailVerifiedAt: dt.nullable(), createdAt: dt, hasPassword: z.boolean(), plan: z.enum(['FREE', 'PREMIUM']), onboarded: z.boolean(),
});
const OnboardingOut = z.object({ wallet: WalletOut, budgets: z.array(BudgetOut) });

// Every handler uses the user id from the JWT; there is no :id route, so there is nothing to tamper with.
@ApiTags('me')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('me')
export class UsersController {
  constructor(private svc: UsersService, private account: AccountService) {}

  @Get()
  @ApiOperation({ summary: 'USER-01: my profile' })
  @ApiData(MeOut)
  @ApiErrors(401)
  me(@CurrentUser() u: AuthUser) { return this.svc.me(u.id); }

  @Patch()
  @ApiOperation({ summary: 'USER-01: update name, avatar, currency, language, month_start_day' })
  @ApiData(MeOut)
  @ApiErrors(400, 401)
  update(@CurrentUser() u: AuthUser, @ZBody(UpdateProfileSchema) dto: any) { return this.svc.update(u.id, dto); }

  @Delete()
  @HttpCode(204)
  @ApiOperation({ summary: 'USER-03: delete my account (soft delete now, purged after 30 days). Password confirmation required for password accounts' })
  @ApiNoContent()
  @ApiErrors(400, 401, 403)
  remove(@CurrentUser() u: AuthUser, @ZBody(DeleteAccountSchema) dto: { password?: string }) { return this.svc.remove(u.id, dto); }

  @Post('onboarding')
  @ApiOperation({ summary: 'USER-02: income -> first wallet -> budget template, in one DB transaction' })
  @ApiData(OnboardingOut, { status: 201 })
  @ApiErrors(400, 401, 409)
  onboarding(@CurrentUser() u: AuthUser, @ZBody(OnboardingSchema) dto: any) { return this.svc.onboard(u.id, dto); }

  @Post('password')
  @HttpCode(204)
  @ApiOperation({ summary: 'BR-04: change my password (current one required); every other session is signed out' })
  @ApiNoContent()
  @ApiErrors(400, 401, 409)
  changePassword(@CurrentUser() u: AuthUser, @ZBody(ChangePasswordSchema) dto: any) { return this.account.changePassword(u, dto); }

  @Get('sessions')
  @ApiOperation({ summary: 'BR-05: my signed-in sessions (live refresh tokens), current first' })
  @ApiData(SessionOut, { array: true })
  @ApiErrors(401)
  sessions(@CurrentUser() u: AuthUser) { return this.account.sessions(u); }

  @Post('sessions/revoke-others')
  @HttpCode(204)
  @ApiOperation({ summary: 'BR-05: sign out every session except this one' })
  @ApiNoContent()
  @ApiErrors(401)
  revokeOthers(@CurrentUser() u: AuthUser) { return this.account.revokeOthers(u); }

  @Delete('sessions/:id')
  @HttpCode(204)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'BR-05: sign out one session (409 CURRENT_SESSION for this one: use log out)' })
  @ApiNoContent()
  @ApiErrors(401, 404, 409)
  revoke(@CurrentUser() u: AuthUser, @Param('id', new ParseUUIDPipe({ exceptionFactory: () => new NotFoundException({ code: 'NOT_FOUND', message: 'Session not found' }) })) id: string) { return this.account.revoke(u, id); }
}

@Module({ controllers: [UsersController], providers: [UsersService, AccountService], exports: [UsersService] })
export class UsersModule {}
