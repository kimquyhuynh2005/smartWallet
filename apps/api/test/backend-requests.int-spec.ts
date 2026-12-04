import { ApplyTemplateOut, ByCategoryOut, CategoryImpactOut, ContributionOut, DashboardOut, GoalOut, RecurringRuleOut, StreakOut, TopNotesOut, TransactionOut } from '@smartwallet/shared';
import { RecurringService } from '../src/recurring/recurring.service';
import { Ctx, Session, balanceOf, createCtx, expectShape, mkBudget, mkTxn, mkWallet, premium, signup, systemCategory } from './helpers';

let ctx: Ctx;
let s: Session;
beforeAll(async () => { ctx = await createCtx(); });
afterAll(async () => { await ctx.app.close(); });
beforeEach(async () => { s = await signup(ctx); });

const V = '/api/v1';
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

describe('BR-02 GET /goals/:id and /goals/:id/contributions', () => {
  it('detail + contribution history newest first, paginated', async () => {
    const g = (await ctx.http().post(`${V}/goals`).set(s.auth).send({ name: 'Laptop', targetAmount: 1_000_000 }).expect(201)).body.data;
    await ctx.http().post(`${V}/goals/${g.id}/contributions`).set(s.auth).send({ amount: 100_000, occurredAt: daysAgo(3) }).expect(201);
    await ctx.http().post(`${V}/goals/${g.id}/contributions`).set(s.auth).send({ amount: 200_000, occurredAt: daysAgo(1), note: 'thưởng' }).expect(201);
    await ctx.http().post(`${V}/goals/${g.id}/contributions`).set(s.auth).send({ amount: -50_000, occurredAt: daysAgo(2) }).expect(201);
    const detail = (await ctx.http().get(`${V}/goals/${g.id}`).set(s.auth).expect(200)).body.data;
    expectShape(GoalOut, detail);
    expect(detail.savedAmount).toBe(250_000);
    const res = await ctx.http().get(`${V}/goals/${g.id}/contributions`).query({ limit: 2 }).set(s.auth).expect(200);
    res.body.data.forEach((c: unknown) => expectShape(ContributionOut, c));
    expect(res.body.data.map((c: any) => c.amount)).toEqual([200_000, -50_000]);
    expect(res.body.meta).toEqual({ page: 1, limit: 2, total: 3 });
  });
  it('404 for another user\'s goal or a malformed id; 400 unknown query; 401 anonymous', async () => {
    const g = (await ctx.http().post(`${V}/goals`).set(s.auth).send({ name: 'x', targetAmount: 1000 }).expect(201)).body.data;
    const other = await signup(ctx);
    await ctx.http().get(`${V}/goals/${g.id}`).set(other.auth).expect(404);
    await ctx.http().get(`${V}/goals/${g.id}/contributions`).set(other.auth).expect(404);
    await ctx.http().get(`${V}/goals/nope/contributions`).set(s.auth).expect(404);
    await ctx.http().get(`${V}/goals/${g.id}/contributions`).query({ foo: 1 }).set(s.auth).expect(400);
    await ctx.http().get(`${V}/goals/${g.id}`).expect(401);
  });
});

describe('BR-08 GET /reports/top-notes', () => {
  it('groups notes case- and accent-insensitively, biggest total first; walletId filters', async () => {
    const w = await mkWallet(ctx, s);
    const w2 = await mkWallet(ctx, s);
    await mkTxn(ctx, s, w.id, { amount: 50_000, note: 'Cà phê Highlands' });
    await mkTxn(ctx, s, w.id, { amount: 45_000, note: 'ca phe highlands' });
    await mkTxn(ctx, s, w2.id, { amount: 300_000, note: 'Shopee' });
    await mkTxn(ctx, s, w.id, { amount: 1_000_000, note: 'Lương', type: 'INCOME' });
    const d = (await ctx.http().get(`${V}/reports/top-notes`).set(s.auth).expect(200)).body.data;
    expectShape(TopNotesOut, d);
    expect(d.items).toEqual([{ note: 'Shopee', count: 1, total: 300_000 }, { note: expect.stringMatching(/highlands/i), count: 2, total: 95_000 }]);
    const only = (await ctx.http().get(`${V}/reports/top-notes`).query({ walletId: w.id, type: 'INCOME' }).set(s.auth).expect(200)).body.data;
    expect(only.items).toEqual([{ note: 'Lương', count: 1, total: 1_000_000 }]);
    await ctx.http().get(`${V}/reports/top-notes`).query({ walletId: (await mkWallet(ctx, await signup(ctx))).id }).set(s.auth).expect(404);
    await ctx.http().get(`${V}/reports/top-notes`).query({ limit: 50 }).set(s.auth).expect(400);
    expect((await ctx.http().get(`${V}/reports/top-notes`).query({ period: '2019-01' }).set(s.auth).expect(403)).body.error.code).toBe('PLAN_LIMIT_REACHED');
  });
});

describe('BR-34 GET /reports/streak', () => {
  it('no total budget -> zeros; days at or under the daily limit count, an over-limit day breaks the run', async () => {
    expect((await ctx.http().get(`${V}/reports/streak`).set(s.auth).expect(200)).body.data).toEqual({ current: 0, best: 0, lastDay: null, dailyLimit: null });
    const w = await mkWallet(ctx, s);
    await mkBudget(ctx, s, null, 31 * 100_000); // >= 100k a day in any period (28-31 days)
    const limit = (await ctx.http().get(`${V}/reports/streak`).set(s.auth)).body.data.dailyLimit as number;
    expect(limit).toBeGreaterThanOrEqual(100_000);
    // first expense 5 days ago (Vietnam noon), over-limit spend 2 days ago, small spend today
    const noonVn = (n: number) => { const d = new Date(Date.now() + 7 * 3600_000 - n * DAY); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 5)).toISOString(); };
    await mkTxn(ctx, s, w.id, { amount: 10_000, occurredAt: noonVn(5) });
    await mkTxn(ctx, s, w.id, { amount: limit + 1, occurredAt: noonVn(2) });
    await mkTxn(ctx, s, w.id, { amount: 1_000, occurredAt: noonVn(0) });
    await mkTxn(ctx, s, w.id, { amount: 9_999_999, type: 'INCOME', occurredAt: noonVn(1) }); // income never counts
    const d = (await ctx.http().get(`${V}/reports/streak`).set(s.auth).expect(200)).body.data;
    expectShape(StreakOut, d);
    // -5, -4, -3 qualify (run of 3), -2 is over the limit, -1 and today qualify again (income ignored)
    expect(d).toMatchObject({ current: 2, best: 3, lastDay: noonVn(0).slice(0, 10) });
    await ctx.http().get(`${V}/reports/streak`).expect(401);
  });
});

describe('BR-23 dashboard previous + BR-09 roll-up and wallet filter', () => {
  it('dashboard carries the previous period totals; by-category can roll sub-categories into the parent and filter one wallet', async () => {
    const w = await mkWallet(ctx, s);
    const w2 = await mkWallet(ctx, s);
    const food = await systemCategory(ctx, s, 'EXPENSE', 'Food & Drinks');
    const coffee = (await ctx.http().post(`${V}/categories`).set(s.auth).send({ nameVi: 'Cà phê', nameEn: 'Coffee', type: 'EXPENSE', parentId: food }).expect(201)).body.data;
    await mkTxn(ctx, s, w.id, { amount: 100_000, categoryId: food });
    await mkTxn(ctx, s, w.id, { amount: 40_000, categoryId: coffee.id });
    await mkTxn(ctx, s, w2.id, { amount: 7_000, categoryId: coffee.id });

    const dash = (await ctx.http().get(`${V}/reports/dashboard`).set(s.auth).expect(200)).body.data;
    expectShape(DashboardOut, dash);
    expect(dash.previous).toMatchObject({ income: 0, expense: 0, net: 0 });
    expect(dash.previous.period < dash.period.label).toBe(true);

    const flat = (await ctx.http().get(`${V}/reports/by-category`).set(s.auth).expect(200)).body.data;
    expect(flat.items).toHaveLength(2);
    const rolled = (await ctx.http().get(`${V}/reports/by-category`).query({ rollup: 'parent' }).set(s.auth).expect(200)).body.data;
    expectShape(ByCategoryOut, rolled);
    expect(rolled.items).toEqual([expect.objectContaining({ categoryId: food, total: 147_000, count: 3, percent: 100 })]);
    const one = (await ctx.http().get(`${V}/reports/by-category`).query({ walletId: w2.id }).set(s.auth).expect(200)).body.data;
    expect(one.total).toBe(7_000);
    const daily = (await ctx.http().get(`${V}/reports/daily`).query({ walletId: w2.id }).set(s.auth).expect(200)).body.data;
    expect(daily.days.reduce((a: number, d: any) => a + d.expense, 0)).toBe(7_000);
    const trend = (await ctx.http().get(`${V}/reports/trend`).query({ walletId: w.id, months: 2 }).set(s.auth).expect(200)).body.data;
    expect(trend.points[1].expense).toBe(140_000);
    await ctx.http().get(`${V}/reports/by-category`).query({ rollup: 'tree' }).set(s.auth).expect(400);
    await ctx.http().get(`${V}/reports/daily`).query({ walletId: (await mkWallet(ctx, await signup(ctx))).id }).set(s.auth).expect(404);
  });
});

describe('BR-19 POST /transactions/:id/restore', () => {
  it('restores a deleted transaction: balance and list come back; restoring twice is 404', async () => {
    const w = await mkWallet(ctx, s, { openingBalance: 100_000 });
    const t = await mkTxn(ctx, s, w.id, { amount: 30_000 });
    await ctx.http().delete(`${V}/transactions/${t.id}`).set(s.auth).expect(204);
    expect(await balanceOf(ctx, s, w.id)).toBe(100_000);
    const res = await ctx.http().post(`${V}/transactions/${t.id}/restore`).set(s.auth).expect(200);
    expectShape(TransactionOut, res.body.data);
    expect(await balanceOf(ctx, s, w.id)).toBe(70_000);
    await ctx.http().get(`${V}/transactions/${t.id}`).set(s.auth).expect(200);
    await ctx.http().post(`${V}/transactions/${t.id}/restore`).set(s.auth).expect(404);
  });
  it('409 RESTORE_EXPIRED after 24 h, 409 WALLET_DELETED, 404 foreign or malformed', async () => {
    const w = await mkWallet(ctx, s);
    const t = await mkTxn(ctx, s, w.id);
    await ctx.http().delete(`${V}/transactions/${t.id}`).set(s.auth).expect(204);
    await ctx.http().post(`${V}/transactions/${t.id}/restore`).set((await signup(ctx)).auth).expect(404);
    await ctx.prisma.transaction.update({ where: { id: t.id }, data: { deletedAt: new Date(Date.now() - 25 * 3600_000) } });
    expect((await ctx.http().post(`${V}/transactions/${t.id}/restore`).set(s.auth).expect(409)).body.error.code).toBe('RESTORE_EXPIRED');
    const t2 = await mkTxn(ctx, s, w.id);
    await ctx.http().delete(`${V}/wallets/${w.id}`).set(s.auth).expect(204);
    expect((await ctx.http().post(`${V}/transactions/${t2.id}/restore`).set(s.auth).expect(409)).body.error.code).toBe('WALLET_DELETED');
    await ctx.http().post(`${V}/transactions/nope/restore`).set(s.auth).expect(404);
    await ctx.http().post(`${V}/transactions/${t.id}/restore`).expect(401);
  });
});

describe('BR-22 includeChildren + BR-24 accent-insensitive search', () => {
  it('categoryId&includeChildren=true matches the sub-categories; q="ca phe" finds "Cà phê"', async () => {
    const w = await mkWallet(ctx, s);
    const food = await systemCategory(ctx, s, 'EXPENSE', 'Food & Drinks');
    const coffee = (await ctx.http().post(`${V}/categories`).set(s.auth).send({ nameVi: 'Cà phê', nameEn: 'Coffee', type: 'EXPENSE', parentId: food }).expect(201)).body.data;
    await mkTxn(ctx, s, w.id, { categoryId: food, note: 'Phở bò' });
    await mkTxn(ctx, s, w.id, { categoryId: coffee.id, note: 'Cà Phê sữa đá 100%' });
    await mkTxn(ctx, s, w.id, { note: 'Đổ xăng' });
    const T = `${V}/transactions`;
    expect((await ctx.http().get(T).query({ categoryId: food }).set(s.auth)).body.meta.total).toBe(1);
    expect((await ctx.http().get(T).query({ categoryId: food, includeChildren: 'true' }).set(s.auth)).body.meta.total).toBe(2);
    for (const q of ['ca phe', 'CÀ PHÊ', 'sua da', 'do xang', '100%']) expect({ q, n: (await ctx.http().get(T).query({ q }).set(s.auth)).body.meta.total }).toEqual({ q, n: 1 });
    expect((await ctx.http().get(T).query({ q: '%' }).set(s.auth)).body.meta.total).toBe(1); // % is literal, not a wildcard
    await ctx.http().get(T).query({ includeChildren: 'yes' }).set(s.auth).expect(400);
  });
});

describe('BR-21 GET /categories/:id/impact', () => {
  it('counts sub-categories, budgets, personal rules and transactions; 403 for a default category, 404 foreign', async () => {
    const w = await mkWallet(ctx, s);
    const parent = (await ctx.http().post(`${V}/categories`).set(s.auth).send({ nameVi: 'Thú cưng', nameEn: 'Pets', type: 'EXPENSE' }).expect(201)).body.data;
    const child = (await ctx.http().post(`${V}/categories`).set(s.auth).send({ nameVi: 'Thức ăn', nameEn: 'Food', type: 'EXPENSE', parentId: parent.id }).expect(201)).body.data;
    await mkBudget(ctx, s, parent.id, 100_000);
    await mkTxn(ctx, s, w.id, { categoryId: child.id, note: 'pate meo' });
    const d = (await ctx.http().get(`${V}/categories/${parent.id}/impact`).set(s.auth).expect(200)).body.data;
    expectShape(CategoryImpactOut, d);
    expect(d).toMatchObject({ children: 1, budgets: 1, transactions: 1 });
    const food = await systemCategory(ctx, s, 'EXPENSE', 'Food & Drinks');
    expect((await ctx.http().get(`${V}/categories/${food}/impact`).set(s.auth).expect(403)).body.error.code).toBe('SYSTEM_CATEGORY_READONLY');
    await ctx.http().get(`${V}/categories/${parent.id}/impact`).set((await signup(ctx)).auth).expect(404);
  });
});

describe('BR-18 pause / resume a recurring rule', () => {
  it('a paused rule generates nothing; resuming skips the missed runs', async () => {
    const w = await mkWallet(ctx, s);
    const rule = (await ctx.http().post(`${V}/recurring-rules`).set(s.auth).send({ walletId: w.id, type: 'EXPENSE', amount: 10_000, frequency: 'DAILY', nextRunAt: daysAgo(3) }).expect(201)).body.data;
    expectShape(RecurringRuleOut, rule);
    expect(rule.isActive).toBe(true);
    const paused = (await ctx.http().patch(`${V}/recurring-rules/${rule.id}`).set(s.auth).send({ isActive: false }).expect(200)).body.data;
    expect(paused.isActive).toBe(false);
    await ctx.app.get(RecurringService).generateDue();
    expect((await ctx.http().get(`${V}/transactions`).set(s.auth)).body.meta.total).toBe(0);
    const resumed = (await ctx.http().patch(`${V}/recurring-rules/${rule.id}`).set(s.auth).send({ isActive: true }).expect(200)).body.data;
    expect(new Date(resumed.nextRunAt).getTime()).toBeGreaterThan(Date.now());
    await ctx.app.get(RecurringService).generateDue();
    expect((await ctx.http().get(`${V}/transactions`).set(s.auth)).body.meta.total).toBe(0);
    await ctx.http().patch(`${V}/recurring-rules/${rule.id}`).set(s.auth).send({ isActive: 'no' }).expect(400);
  });
});

describe('BR-16 apply-template dryRun + BR-17 onboarding with edited budgets', () => {
  it('dryRun returns the plan and writes nothing', async () => {
    const res = await ctx.http().post(`${V}/budgets/apply-template`).set(s.auth).send({ template: '50_30_20', monthlyIncome: 10_000_000, dryRun: true }).expect(200);
    expectShape(ApplyTemplateOut, res.body.data);
    expect(res.body.data).toMatchObject({ dryRun: true, budgets: [], totalBudget: 8_000_000, created: 5, truncatedByPlan: 2 }); // Free: 5 budgets
    expect(res.body.data.preview.filter((p: any) => p.action === 'create')).toHaveLength(5);
    expect(res.body.data.preview[0]).toMatchObject({ categoryId: null, limitAmount: 8_000_000, action: 'create' });
    expect((await ctx.http().get(`${V}/budgets`).set(s.auth)).body.data).toEqual([]);
    const real = (await ctx.http().post(`${V}/budgets/apply-template`).set(s.auth).send({ template: '50_30_20', monthlyIncome: 10_000_000 }).expect(200)).body.data;
    expect(real.preview).toEqual(res.body.data.preview); // the preview is exactly what applying does
    expect(real.budgets).toHaveLength(5);
  });
  it('onboarding stores exactly the edited budgets in one go; 403 over the plan, 404 unknown category, 422 income category', async () => {
    const food = await systemCategory(ctx, s, 'EXPENSE', 'Food & Drinks');
    const salary = await systemCategory(ctx, s, 'INCOME', 'Salary');
    const body = (budgets: object[]) => ({ monthlyIncome: 10_000_000, wallet: { name: 'Ví', type: 'CASH' }, template: 'NONE', budgets });
    const tooMany = Array.from({ length: 6 }, (_, i) => ({ categoryId: i === 0 ? null : `00000000-0000-4000-8000-00000000000${i}`, limitAmount: 1000 }));
    expect((await ctx.http().post(`${V}/me/onboarding`).set(s.auth).send(body(tooMany)).expect(403)).body.error.code).toBe('PLAN_LIMIT_REACHED');
    await ctx.http().post(`${V}/me/onboarding`).set(s.auth).send(body([{ categoryId: '00000000-0000-4000-8000-000000000009', limitAmount: 1000 }])).expect(404);
    await ctx.http().post(`${V}/me/onboarding`).set(s.auth).send(body([{ categoryId: salary, limitAmount: 1000 }])).expect(422);
    await ctx.http().post(`${V}/me/onboarding`).set(s.auth).send(body([{ categoryId: food, limitAmount: 1 }, { categoryId: food, limitAmount: 2 }])).expect(400);
    expect((await ctx.http().get(`${V}/wallets`).set(s.auth)).body.data).toEqual([]); // nothing half-written
    const res = await ctx.http().post(`${V}/me/onboarding`).set(s.auth).send(body([{ categoryId: null, limitAmount: 7_000_000 }, { categoryId: food, limitAmount: 2_500_000 }])).expect(201);
    expect(res.body.data.budgets.map((b: any) => [b.categoryId, Number(b.limitAmount)])).toEqual([[null, 7_000_000], [food, 2_500_000]]);
  });
});

describe('BR-20 CSV confirm with per-row category override', () => {
  const CSV = ['date,amount,note', '05/11/2026,-50000,Phở bò', '06/11/2026,-30000,Grab đi học'].join('\n');
  it('the chosen category wins over the suggestion; a bad override is rejected without consuming the preview', async () => {
    await premium(ctx, s);
    const w = await mkWallet(ctx, s);
    const shopping = await systemCategory(ctx, s, 'EXPENSE', 'Shopping');
    const salary = await systemCategory(ctx, s, 'INCOME', 'Salary');
    const prev = (await ctx.http().post(`${V}/transactions/import`).set(s.auth).field('walletId', w.id).attach('file', Buffer.from(CSV), { filename: 'a.csv', contentType: 'text/csv' }).expect(200)).body.data;
    const C = `${V}/transactions/import/${prev.importId}/confirm`;
    expect((await ctx.http().post(C).set(s.auth).send({ rows: [{ line: 2, categoryId: salary }] }).expect(422)).body.error.code).toBe('CATEGORY_TYPE_MISMATCH');
    expect((await ctx.http().post(C).set(s.auth).send({ rows: [{ line: 99, categoryId: shopping }] }).expect(422)).body.error.code).toBe('UNKNOWN_LINE');
    const done = (await ctx.http().post(C).set(s.auth).send({ rows: [{ line: 2, categoryId: shopping }, { line: 3, categoryId: null }] }).expect(200)).body.data;
    expect(done.imported).toBe(2);
    const rows = await ctx.prisma.transaction.findMany({ where: { id: { in: done.transactionIds } }, orderBy: { occurredAt: 'asc' } });
    expect(rows.map((r) => r.categoryId)).toEqual([shopping, null]);
  });
});
