import { z } from 'zod';
import { CategoryType, Money, PasswordSchema } from './base';

/**
 * Endpoints added after the frontend track (docs/backend-requests.md, BR-nn).
 * Request schemas validate (strict) AND document; the *Out schemas are what the API returns (contract tests assert them).
 */
const Uuid = z.string().uuid();
const IsoDateTime = z.string().datetime();
const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const PeriodString = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'expected YYYY-MM');
const hasKeys = (v: object) => Object.keys(v).length > 0;
const nonEmpty = { message: 'at least one field is required' };
const PlanCodeEnum = z.enum(['FREE', 'PREMIUM']);
const page = { page: z.coerce.number().int().min(1).default(1) };

// ---------------- BR-01 / BR-06 / BR-28 subscriptions ----------------
export const PlanLimitsSchema = z
  .object({ max_wallets: z.number().int().positive().nullable(), max_budgets: z.number().int().positive().nullable(), max_goals: z.number().int().positive().nullable(), history_months: z.number().int().positive().nullable() })
  .strict();
export const PlanInfoOut = z.object({
  plan: PlanCodeEnum,
  limits: PlanLimitsSchema,
  usage: z.object({ wallets: z.number().int(), budgets: z.number().int(), goals: z.number().int() }),
  currentPeriodEnd: IsoDateTime.nullable(),
  cancelAtPeriodEnd: z.boolean(),
  premiumPriceVnd: Money,
});
export const CancelSubscriptionOut = z.object({ plan: PlanCodeEnum, currentPeriodEnd: IsoDateTime.nullable(), cancelAtPeriodEnd: z.boolean() });

// ---------------- BR-03 / BR-04 / BR-05 account ----------------
export const ResendVerificationSchema = z.object({ email: z.string().trim().toLowerCase().email().max(254) }).strict();
export const ChangePasswordSchema = z.object({ currentPassword: z.string().min(1).max(72), newPassword: PasswordSchema }).strict();
export const SessionOut = z.object({ id: Uuid, device: z.string(), place: z.string(), lastActiveAt: IsoDateTime, current: z.boolean() });

// ---------------- BR-02 goals ----------------
export const ContributionsQuerySchema = z.object({ ...page, limit: z.coerce.number().int().min(1).max(100).default(50) }).strict();

// ---------------- BR-08 / BR-34 reports ----------------
export const TopNotesQuerySchema = z
  .object({ period: PeriodString.optional(), type: CategoryType.default('EXPENSE'), limit: z.coerce.number().int().min(1).max(20).default(8), walletId: Uuid.optional() })
  .strict();
export const TopNotesOut = z.object({ period: PeriodString, items: z.array(z.object({ note: z.string(), count: z.number().int(), total: Money })) });
export const StreakOut = z.object({
  current: z.number().int(),
  best: z.number().int(),
  lastDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  dailyLimit: Money.nullable(), // total budget / days of the period; null = no total budget
});

// ---------------- BR-21 categories ----------------
export const CategoryImpactOut = z.object({ children: z.number().int(), budgets: z.number().int(), rules: z.number().int(), transactions: z.number().int() });

// ---------------- BR-10..14 admin (ADM-01) ----------------
export const AdminUsersQuerySchema = z
  .object({ q: z.string().trim().min(1).max(100).optional(), ...page, limit: z.coerce.number().int().min(1).max(100).default(100) })
  .strict();
export const AdminUserOut = z.object({
  id: Uuid, email: z.string(), fullName: z.string(), role: z.enum(['USER', 'ADMIN']), status: z.enum(['ACTIVE', 'LOCKED']), plan: PlanCodeEnum, createdAt: IsoDateTime,
});
export const AdminUpdateUserSchema = z
  .object({ status: z.enum(['ACTIVE', 'LOCKED']), plan: PlanCodeEnum })
  .partial()
  .strict()
  .refine(hasKeys, nonEmpty);
export const AdminGrowthQuerySchema = z.object({ months: z.coerce.number().int().min(2).max(24).default(12) }).strict();
export const AdminGrowthOut = z.object({
  months: z.number().int(),
  points: z.array(z.object({ period: PeriodString, newUsers: z.number().int(), totalUsers: z.number().int(), premium: z.number().int() })),
});
export const AdminCategoryOut = z.object({
  id: Uuid, nameVi: z.string(), nameEn: z.string(), type: CategoryType, icon: z.string().nullable(), color: z.string().nullable(), keywordCount: z.number().int(),
});
export const AdminCreateCategorySchema = z
  .object({ nameVi: z.string().trim().min(1).max(60), nameEn: z.string().trim().min(1).max(60), type: CategoryType, icon: z.string().max(40).nullable().optional(), color: HexColor.nullable().optional() })
  .strict();
export const AdminUpdateCategorySchema = z
  .object({ nameVi: z.string().trim().min(1).max(60), nameEn: z.string().trim().min(1).max(60), icon: z.string().max(40).nullable(), color: HexColor.nullable() })
  .partial()
  .strict()
  .refine(hasKeys, nonEmpty);
export const AdminRuleOut = z.object({ id: Uuid, keyword: z.string(), categoryId: Uuid, weight: z.number().int() });
export const AdminCreateRuleSchema = z
  .object({ keyword: z.string().trim().min(2).max(40), categoryId: Uuid, weight: z.number().int().min(1).max(10).default(1) })
  .strict();
export const AdminPlanOut = z.object({ code: PlanCodeEnum, name: z.string(), priceVnd: Money, limits: PlanLimitsSchema, users: z.number().int() });
export const AdminUpdatePlanSchema = z
  .object({ limits: PlanLimitsSchema, priceVnd: Money.min(0) })
  .partial()
  .strict()
  .refine(hasKeys, nonEmpty);
