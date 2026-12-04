import { AdminCategoryOut, AdminGrowthOut, AdminPlanOut, AdminRuleOut, AdminUserOut } from '@smartwallet/shared';
import { Ctx, Session, createCtx, expectShape, mkWallet, premium, signup } from './helpers';

let ctx: Ctx;
let admin: Session;
const A = '/api/v1/admin';
const V = '/api/v1';
const FREE_LIMITS = { max_wallets: 3, max_budgets: 5, max_goals: 2, history_months: 6 };

beforeAll(async () => {
  ctx = await createCtx();
  admin = await signup(ctx);
  await ctx.prisma.user.update({ where: { id: admin.userId }, data: { role: 'ADMIN' } }); // role is re-read from the DB on every request
});
afterAll(async () => {
  await ctx.prisma.plan.update({ where: { code: 'FREE' }, data: { limits: FREE_LIMITS } }); // never leak a changed plan into other spec files
  await ctx.app.close();
});

describe('ADM-01 access', () => {
  it('every admin route is 403 for a USER and 401 anonymous', async () => {
    const u = await signup(ctx);
    for (const [m, p] of [['get', '/users'], ['get', '/stats/growth'], ['get', '/categories'], ['get', '/category-rules'], ['get', '/plans'], ['patch', `/users/${u.userId}`]] as const) {
      await (ctx.http() as any)[m](`${A}${p}`).set(u.auth).send({ status: 'LOCKED' }).expect(403);
      await (ctx.http() as any)[m](`${A}${p}`).expect(401);
    }
  });
});

describe('BR-10 / BR-27 users', () => {
  it('GET /admin/users is paginated ({data, meta}), searchable and shows the plan', async () => {
    const u = await signup(ctx);
    await premium(ctx, u);
    const res = await ctx.http().get(`${A}/users`).query({ q: u.email.toUpperCase().slice(0, 9), limit: 5 }).set(admin.auth).expect(200);
    expect(res.body.meta).toMatchObject({ page: 1, limit: 5 });
    res.body.data.forEach((x: unknown) => expectShape(AdminUserOut, x));
    expect(res.body.data.find((x: any) => x.id === u.userId)).toMatchObject({ email: u.email, plan: 'PREMIUM', status: 'ACTIVE' });
    await ctx.http().get(`${A}/users`).query({ limit: 101 }).set(admin.auth).expect(400);
  });
  it('PATCH locks a user (signed out at once) and unlocks; changes the plan both ways', async () => {
    const u = await signup(ctx);
    await mkWallet(ctx, u);
    const locked = (await ctx.http().patch(`${A}/users/${u.userId}`).set(admin.auth).send({ status: 'LOCKED' }).expect(200)).body.data;
    expectShape(AdminUserOut, locked);
    expect(locked.status).toBe('LOCKED');
    await ctx.http().get(`${V}/wallets`).set(u.auth).expect(401);
    await ctx.http().post(`${V}/auth/refresh`).set('Cookie', u.cookie).expect(401);
    await ctx.http().patch(`${A}/users/${u.userId}`).set(admin.auth).send({ status: 'ACTIVE' }).expect(200);
    await ctx.http().post(`${V}/auth/login`).send({ email: u.email, password: 'Passw0rd!x' }).expect(200);

    expect((await ctx.http().patch(`${A}/users/${u.userId}`).set(admin.auth).send({ plan: 'PREMIUM' }).expect(200)).body.data.plan).toBe('PREMIUM');
    const plan = (await ctx.http().get(`${V}/subscriptions/me`).set(u.auth)).body.data;
    expect(plan).toMatchObject({ plan: 'PREMIUM', currentPeriodEnd: null });
    expect((await ctx.http().patch(`${A}/users/${u.userId}`).set(admin.auth).send({ plan: 'FREE' }).expect(200)).body.data.plan).toBe('FREE');
    expect((await ctx.http().get(`${V}/subscriptions/me`).set(u.auth)).body.data.plan).toBe('FREE');
  });
  it('409 for myself or another admin, 404 unknown/malformed id, 400 empty or unknown body', async () => {
    expect((await ctx.http().patch(`${A}/users/${admin.userId}`).set(admin.auth).send({ status: 'LOCKED' }).expect(409)).body.error.code).toBe('CANNOT_MODIFY_SELF');
    const other = await signup(ctx);
    await ctx.prisma.user.update({ where: { id: other.userId }, data: { role: 'ADMIN' } });
    expect((await ctx.http().patch(`${A}/users/${other.userId}`).set(admin.auth).send({ plan: 'PREMIUM' }).expect(409)).body.error.code).toBe('CANNOT_MODIFY_ADMIN');
    await ctx.http().patch(`${A}/users/00000000-0000-4000-8000-000000000000`).set(admin.auth).send({ status: 'LOCKED' }).expect(404);
    await ctx.http().patch(`${A}/users/nope`).set(admin.auth).send({ status: 'LOCKED' }).expect(404);
    await ctx.http().patch(`${A}/users/${other.userId}`).set(admin.auth).send({}).expect(400);
    await ctx.http().patch(`${A}/users/${other.userId}`).set(admin.auth).send({ role: 'ADMIN' }).expect(400);
  });
});

describe('BR-11 growth', () => {
  it('N calendar months, oldest first, the last one includes users created now', async () => {
    const before = (await ctx.http().get(`${A}/stats/growth`).query({ months: 3 }).set(admin.auth).expect(200)).body.data;
    expectShape(AdminGrowthOut, before);
    expect(before.points).toHaveLength(3);
    expect(before.points[2].period > before.points[1].period).toBe(true);
    await signup(ctx);
    const after = (await ctx.http().get(`${A}/stats/growth`).query({ months: 3 }).set(admin.auth)).body.data;
    expect(after.points[2].newUsers).toBe(before.points[2].newUsers + 1);
    expect(after.points[2].totalUsers).toBe(before.points[2].totalUsers + 1);
    await ctx.http().get(`${A}/stats/growth`).query({ months: 99 }).set(admin.auth).expect(400);
  });
});

describe('BR-12 default categories + BR-13 global keywords', () => {
  it('create -> visible to every user -> keyword drives suggestions -> delete', async () => {
    const name = `Pets ${Date.now()}`;
    const cat = (await ctx.http().post(`${A}/categories`).set(admin.auth).send({ nameVi: 'Thú cưng', nameEn: name, type: 'EXPENSE', icon: 'paw' }).expect(201)).body.data;
    expectShape(AdminCategoryOut, cat);
    expect(cat.keywordCount).toBe(0);
    const u = await signup(ctx);
    expect((await ctx.http().get(`${V}/categories`).set(u.auth)).body.data.find((c: any) => c.id === cat.id)).toMatchObject({ isSystem: true, nameEn: name });

    const kw = `Pate Mèo ${Math.random().toString(36).replace(/[^a-z]/g, '').slice(0, 6) || 'xyz'}`;
    const rule = (await ctx.http().post(`${A}/category-rules`).set(admin.auth).send({ keyword: kw, categoryId: cat.id }).expect(201)).body.data;
    expectShape(AdminRuleOut, rule);
    expect(rule.keyword).toBe(kw.toLowerCase().replace('è', 'e'));
    expect((await ctx.http().post(`${A}/category-rules`).set(admin.auth).send({ keyword: kw.toUpperCase(), categoryId: cat.id }).expect(409)).body.error.code).toBe('RULE_EXISTS');
    const sug = (await ctx.http().post(`${V}/categories/suggest`).set(u.auth).send({ note: `mua ${kw}` }).expect(200)).body.data;
    expect(sug.suggestions[0].categoryId).toBe(cat.id);
    expect((await ctx.http().get(`${A}/categories`).set(admin.auth)).body.data.find((c: any) => c.id === cat.id).keywordCount).toBe(1);

    const renamed = (await ctx.http().patch(`${A}/categories/${cat.id}`).set(admin.auth).send({ nameVi: 'Thú nuôi', color: '#112233' }).expect(200)).body.data;
    expect(renamed).toMatchObject({ nameVi: 'Thú nuôi', color: '#112233' });

    await ctx.http().delete(`${A}/category-rules/${rule.id}`).set(admin.auth).expect(204);
    await ctx.http().delete(`${A}/category-rules/${rule.id}`).set(admin.auth).expect(404);
    await ctx.http().delete(`${A}/categories/${cat.id}`).set(admin.auth).expect(204);
    expect((await ctx.http().get(`${V}/categories`).set(u.auth)).body.data.some((c: any) => c.id === cat.id)).toBe(false);
    await ctx.http().patch(`${A}/categories/${cat.id}`).set(admin.auth).send({ nameVi: 'x' }).expect(404);
  });
  it('409 for a duplicate name or a category the budget templates use; 404 for a user category; 400 invalid body', async () => {
    const cats = (await ctx.http().get(`${A}/categories`).set(admin.auth).expect(200)).body.data;
    const food = cats.find((c: any) => c.nameEn === 'Food & Drinks' && c.type === 'EXPENSE');
    expect((await ctx.http().delete(`${A}/categories/${food.id}`).set(admin.auth).expect(409)).body.error.code).toBe('TEMPLATE_CATEGORY');
    expect((await ctx.http().patch(`${A}/categories/${food.id}`).set(admin.auth).send({ nameEn: 'Food' }).expect(409)).body.error.code).toBe('TEMPLATE_CATEGORY');
    await ctx.http().patch(`${A}/categories/${food.id}`).set(admin.auth).send({ icon: 'utensils' }).expect(200); // styling is fine
    expect((await ctx.http().post(`${A}/categories`).set(admin.auth).send({ nameVi: 'x', nameEn: 'food & drinks', type: 'EXPENSE' }).expect(409)).body.error.code).toBe('CATEGORY_EXISTS');
    const u = await signup(ctx);
    const mine = (await ctx.http().post(`${V}/categories`).set(u.auth).send({ nameVi: 'Riêng', nameEn: 'Mine', type: 'EXPENSE' }).expect(201)).body.data;
    await ctx.http().patch(`${A}/categories/${mine.id}`).set(admin.auth).send({ nameVi: 'x' }).expect(404);
    await ctx.http().post(`${A}/category-rules`).set(admin.auth).send({ keyword: 'zz', categoryId: mine.id }).expect(404);
    await ctx.http().post(`${A}/categories`).set(admin.auth).send({ nameVi: 'x', nameEn: 'y', type: 'TRANSFER' }).expect(400);
    await ctx.http().post(`${A}/category-rules`).set(admin.auth).send({ keyword: 'x', categoryId: food.id }).expect(400);
  });
});

describe('BR-14 plans', () => {
  it('lists plans with limits, price and user counts; a limit change applies to users at once', async () => {
    const list = (await ctx.http().get(`${A}/plans`).set(admin.auth).expect(200)).body.data;
    list.forEach((p: unknown) => expectShape(AdminPlanOut, p));
    expect(list.map((p: any) => p.code)).toEqual(['FREE', 'PREMIUM']);
    expect(list[0].limits).toEqual(FREE_LIMITS);

    const u = await signup(ctx);
    for (let i = 0; i < 3; i++) await mkWallet(ctx, u);
    await ctx.http().post(`${V}/wallets`).set(u.auth).send({ name: 'x', type: 'CASH' }).expect(403);
    const upd = (await ctx.http().patch(`${A}/plans/FREE`).set(admin.auth).send({ limits: { ...FREE_LIMITS, max_wallets: 4 } }).expect(200)).body.data;
    expect(upd.limits.max_wallets).toBe(4);
    await ctx.http().post(`${V}/wallets`).set(u.auth).send({ name: 'x', type: 'CASH' }).expect(201);
    await ctx.http().patch(`${A}/plans/FREE`).set(admin.auth).send({ limits: FREE_LIMITS }).expect(200);

    const price = (await ctx.http().patch(`${A}/plans/PREMIUM`).set(admin.auth).send({ priceVnd: 59_000 }).expect(200)).body.data;
    expect(price.priceVnd).toBe(59_000);
    expect((await ctx.http().get(`${V}/subscriptions/me`).set(u.auth)).body.data.premiumPriceVnd).toBe(59_000);
    await ctx.http().patch(`${A}/plans/PREMIUM`).set(admin.auth).send({ priceVnd: 49_000 }).expect(200);
  });
  it('400 partial / invalid limits, 404 unknown plan, 422 price on Free', async () => {
    await ctx.http().patch(`${A}/plans/FREE`).set(admin.auth).send({ limits: { max_wallets: 4 } }).expect(400);
    await ctx.http().patch(`${A}/plans/FREE`).set(admin.auth).send({ limits: { ...FREE_LIMITS, max_wallets: 0 } }).expect(400);
    await ctx.http().patch(`${A}/plans/GOLD`).set(admin.auth).send({ priceVnd: 1 }).expect(404);
    expect((await ctx.http().patch(`${A}/plans/FREE`).set(admin.auth).send({ priceVnd: 1000 }).expect(422)).body.error.code).toBe('FREE_PLAN_PRICE');
  });
});
