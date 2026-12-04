import { CancelSubscriptionOut, NotificationOut, PlanInfoOut, SessionOut } from '@smartwallet/shared';
import { Ctx, PASSWORD, Session, cookieOf, createCtx, expectShape, mkBudget, mkWallet, premium, signup, systemCategory, uniqueEmail } from './helpers';

let ctx: Ctx;
beforeAll(async () => { ctx = await createCtx(); });
afterAll(async () => { await ctx.app.close(); });

const V = '/api/v1';
const login = (email: string, password = PASSWORD, ua = 'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0') =>
  ctx.http().post(`${V}/auth/login`).set('User-Agent', ua).send({ email, password });

describe('BR-01 GET /subscriptions/me', () => {
  it('Free: plan, limits from plans.limits, live usage; schema-valid', async () => {
    const s = await signup(ctx);
    await mkWallet(ctx, s);
    await mkWallet(ctx, s);
    await mkBudget(ctx, s, null, 5_000_000);
    const res = await ctx.http().get(`${V}/subscriptions/me`).set(s.auth).expect(200);
    expectShape(PlanInfoOut, res.body.data);
    expect(res.body.data).toMatchObject({
      plan: 'FREE', limits: { max_wallets: 3, max_budgets: 5, max_goals: 2, history_months: 6 }, usage: { wallets: 2, budgets: 1, goals: 0 },
      currentPeriodEnd: null, cancelAtPeriodEnd: false,
    });
    expect(res.body.data.premiumPriceVnd).toBeGreaterThan(0);
  });
  it('Premium: unlimited (null) limits and the paid period end; 401 anonymous', async () => {
    const s = await signup(ctx);
    await premium(ctx, s);
    const d = (await ctx.http().get(`${V}/subscriptions/me`).set(s.auth).expect(200)).body.data;
    expect(d).toMatchObject({ plan: 'PREMIUM', limits: { max_wallets: null, max_budgets: null, max_goals: null, history_months: null } });
    expect(new Date(d.currentPeriodEnd).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
    await ctx.http().get(`${V}/subscriptions/me`).expect(401);
  });
});

describe('BR-06 POST /subscriptions/cancel', () => {
  it('Premium stays until the end of the paid period, flagged cancelAtPeriodEnd; calling again is harmless', async () => {
    const s = await signup(ctx);
    await premium(ctx, s);
    const res = await ctx.http().post(`${V}/subscriptions/cancel`).set(s.auth).expect(200);
    expectShape(CancelSubscriptionOut, res.body.data);
    expect(res.body.data).toMatchObject({ plan: 'PREMIUM', cancelAtPeriodEnd: true });
    expect((await ctx.http().get(`${V}/subscriptions/me`).set(s.auth)).body.data).toMatchObject({ plan: 'PREMIUM', cancelAtPeriodEnd: true });
    await ctx.http().post(`${V}/subscriptions/cancel`).set(s.auth).expect(200);
  });
  it('after the paid period ends the user is Free again and keeps their data', async () => {
    const s = await signup(ctx);
    await premium(ctx, s);
    for (let i = 0; i < 4; i++) await mkWallet(ctx, s);
    await ctx.http().post(`${V}/subscriptions/cancel`).set(s.auth).expect(200);
    await ctx.prisma.subscription.updateMany({ where: { userId: s.userId, status: 'ACTIVE', cancelAtPeriodEnd: true }, data: { currentPeriodEnd: new Date(Date.now() - 1000) } });
    const d = (await ctx.http().get(`${V}/subscriptions/me`).set(s.auth).expect(200)).body.data;
    expect(d).toMatchObject({ plan: 'FREE', usage: { wallets: 4 } });
    expect((await ctx.http().post(`${V}/wallets`).set(s.auth).send({ name: 'x', type: 'CASH' }).expect(403)).body.error.code).toBe('PLAN_LIMIT_REACHED');
  });
  it('409 NOT_PREMIUM for a Free user', async () => {
    const s = await signup(ctx);
    expect((await ctx.http().post(`${V}/subscriptions/cancel`).set(s.auth).expect(409)).body.error.code).toBe('NOT_PREMIUM');
  });
});

describe('BR-03 POST /auth/resend-verification', () => {
  it('re-sends a working 24 h link to an unverified account, at most once a minute', async () => {
    const email = uniqueEmail();
    await signup(ctx, { email, verify: false });
    const before = ctx.mail.count(email);
    await ctx.http().post(`${V}/auth/resend-verification`).send({ email: email.toUpperCase() }).expect(204);
    expect(ctx.mail.count(email)).toBe(before + 1);
    await ctx.http().post(`${V}/auth/resend-verification`).send({ email }).expect(204); // cooldown: no second mail
    expect(ctx.mail.count(email)).toBe(before + 1);
    await ctx.http().post(`${V}/auth/verify-email`).send({ token: ctx.mail.tokenFor(email) }).expect(204);
    await login(email).expect(200);
  });
  it('204 without a mail for unknown or already verified accounts (no enumeration); 400 on a bad email', async () => {
    const s = await signup(ctx);
    const before = ctx.mail.count(s.email);
    await ctx.http().post(`${V}/auth/resend-verification`).send({ email: s.email }).expect(204);
    await ctx.http().post(`${V}/auth/resend-verification`).send({ email: uniqueEmail() }).expect(204);
    expect(ctx.mail.count(s.email)).toBe(before);
    await ctx.http().post(`${V}/auth/resend-verification`).send({ email: 'nope' }).expect(400);
    await ctx.http().post(`${V}/auth/resend-verification`).send({ email: s.email, extra: 1 }).expect(400);
  });
});

describe('BR-04 POST /me/password', () => {
  it('changes the password, keeps this session, signs every other session out', async () => {
    const s = await signup(ctx);
    const other = await login(s.email).expect(200);
    await ctx.http().post(`${V}/me/password`).set(s.auth).send({ currentPassword: PASSWORD, newPassword: 'N3wPassword!' }).expect(204);
    await login(s.email).expect(401);
    await login(s.email, 'N3wPassword!').expect(200);
    await ctx.http().post(`${V}/auth/refresh`).set('Cookie', s.cookie).expect(200); // this session survives
    await ctx.http().post(`${V}/auth/refresh`).set('Cookie', cookieOf(other)).expect(401); // the other one is gone
  });
  it('400 WRONG_PASSWORD, 400 on a weak new password, 401 anonymous', async () => {
    const s = await signup(ctx);
    expect((await ctx.http().post(`${V}/me/password`).set(s.auth).send({ currentPassword: 'wrong-1', newPassword: 'N3wPassword!' }).expect(400)).body.error.code).toBe('WRONG_PASSWORD');
    expect((await ctx.http().post(`${V}/me/password`).set(s.auth).send({ currentPassword: PASSWORD, newPassword: 'short' }).expect(400)).body.error.code).toBe('VALIDATION_ERROR');
    await ctx.http().post(`${V}/me/password`).send({ currentPassword: PASSWORD, newPassword: 'N3wPassword!' }).expect(401);
    await login(s.email).expect(200); // unchanged
  });
});

describe('BR-05 /me/sessions', () => {
  it('lists live sessions (current first, device from the User-Agent), revokes one, then all others', async () => {
    const s = await signup(ctx);
    const phone = await login(s.email, PASSWORD, 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1').expect(200);
    const tablet = await login(s.email, PASSWORD, 'Mozilla/5.0 (Linux; Android 14) Chrome/130.0').expect(200);
    const list = (await ctx.http().get(`${V}/me/sessions`).set(s.auth).expect(200)).body.data;
    list.forEach((x: unknown) => expectShape(SessionOut, x));
    expect(list).toHaveLength(3);
    expect(list[0].current).toBe(true);
    expect(list.filter((x: any) => x.current)).toHaveLength(1);
    expect(list.map((x: any) => x.device)).toEqual(expect.arrayContaining(['Safari on iOS', 'Chrome on Android']));

    const iphone = list.find((x: any) => x.device === 'Safari on iOS');
    await ctx.http().delete(`${V}/me/sessions/${iphone.id}`).set(s.auth).expect(204);
    await ctx.http().post(`${V}/auth/refresh`).set('Cookie', cookieOf(phone)).expect(401);
    // revoking a session is not "token theft": my own session is untouched
    await ctx.http().post(`${V}/auth/refresh`).set('Cookie', s.cookie).expect(200);

    const refreshed = await ctx.http().post(`${V}/auth/refresh`).set('User-Agent', 'Mozilla/5.0 (Linux; Android 14) Chrome/130.0').set('Cookie', cookieOf(tablet)).expect(200);
    const tabletAuth = { Authorization: `Bearer ${refreshed.body.data.accessToken}` };
    await ctx.http().post(`${V}/me/sessions/revoke-others`).set(tabletAuth).expect(204);
    const left = (await ctx.http().get(`${V}/me/sessions`).set(tabletAuth).expect(200)).body.data;
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ current: true, device: 'Chrome on Android' });
  });
  it('409 CURRENT_SESSION for my own session; 404 for an unknown, foreign or malformed id; 401 anonymous', async () => {
    const s = await signup(ctx);
    const me = (await ctx.http().get(`${V}/me/sessions`).set(s.auth)).body.data[0];
    expect((await ctx.http().delete(`${V}/me/sessions/${me.id}`).set(s.auth).expect(409)).body.error.code).toBe('CURRENT_SESSION');
    const other = await signup(ctx);
    const theirs = (await ctx.http().get(`${V}/me/sessions`).set(other.auth)).body.data[0];
    await ctx.http().delete(`${V}/me/sessions/${theirs.id}`).set(s.auth).expect(404);
    await ctx.http().delete(`${V}/me/sessions/not-a-uuid`).set(s.auth).expect(404);
    await ctx.http().get(`${V}/me/sessions`).expect(401);
  });
});

describe('BR-25 admins count as onboarded', () => {
  it('GET /me says onboarded for an ADMIN without wallets, not for a USER', async () => {
    const s = await signup(ctx);
    expect((await ctx.http().get(`${V}/me`).set(s.auth)).body.data.onboarded).toBe(false);
    await ctx.prisma.user.update({ where: { id: s.userId }, data: { role: 'ADMIN' } });
    expect((await ctx.http().get(`${V}/me`).set(s.auth)).body.data.onboarded).toBe(true);
  });
});

describe('BR-26 notification text in both languages + BR-15 unread count', () => {
  it('alerts carry messageVi and messageEn; message follows the user locale; unread-count counts them', async () => {
    const s = await signup(ctx);
    const w = await mkWallet(ctx, s);
    const food = await systemCategory(ctx, s, 'EXPENSE', 'Food & Drinks');
    await mkBudget(ctx, s, food, 100_000);
    const created = (await ctx.http().post(`${V}/transactions`).set(s.auth).send({ walletId: w.id, categoryId: food, type: 'EXPENSE', amount: 85_000, occurredAt: new Date().toISOString() }).expect(201)).body.data;
    expect(created.triggeredAlerts[0]).toMatchObject({ message: 'Đã dùng 85% ngân sách Ăn uống', messageVi: 'Đã dùng 85% ngân sách Ăn uống', messageEn: '85% of Food & Drinks used' });
    const list = (await ctx.http().get(`${V}/notifications`).set(s.auth).expect(200)).body.data;
    expectShape(NotificationOut, list[0]);
    expect(list[0]).toMatchObject({ messageVi: 'Đã dùng 85% ngân sách Ăn uống', messageEn: '85% of Food & Drinks used' });
    expect((await ctx.http().get(`${V}/notifications/unread-count`).set(s.auth).expect(200)).body.data).toEqual({ unread: 1 });
    await ctx.http().patch(`${V}/me`).set(s.auth).send({ locale: 'en' }).expect(200);
    expect((await ctx.http().get(`${V}/notifications`).set(s.auth)).body.data[0].message).toBe('85% of Food & Drinks used');
    await ctx.http().post(`${V}/notifications/read-all`).set(s.auth).expect(200);
    expect((await ctx.http().get(`${V}/notifications/unread-count`).set(s.auth)).body.data).toEqual({ unread: 0 });
    await ctx.http().get(`${V}/notifications/unread-count`).expect(401);
  });
});
