import { DevController } from '../dev/dev.module';
import { ConsoleMailService, DEV_MAILBOX } from '../mail/mail.service';
import { foldVietnamese, VI_MARKED, VI_PLAIN } from '../transactions/transactions.repository';
import { describeDevice } from './account.service';

describe('BR-05 describeDevice', () => {
  it.each([
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36', 'Chrome on Windows'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1', 'Safari on iOS'],
    ['Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36', 'Chrome on Android'],
    ['Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/130.0 Safari/537.36 Edg/130.0', 'Edge on Windows'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0; rv:131.0) Gecko/20100101 Firefox/131.0', 'Firefox on macOS'],
    ['curl/8.4.0', 'API client'],
    [null, 'Unknown device'],
  ])('%s -> %s', (ua, expected) => expect(describeDevice(ua)).toBe(expected));
});

describe('BR-24 Vietnamese folding (JS side and the SQL translate() table)', () => {
  it('strips every mark and đ, keeps other characters', () => {
    expect(foldVietnamese('Cà Phê Sữa Đá 100%')).toBe('ca phe sua da 100%');
    expect(foldVietnamese('Nguyễn Thị Hồng Nhung')).toBe('nguyen thi hong nhung');
  });
  it('the translate() tables line up letter by letter', () => {
    expect([...VI_MARKED]).toHaveLength([...VI_PLAIN].length);
    [...VI_MARKED].forEach((c, i) => expect(foldVietnamese(c)).toBe(VI_PLAIN[i]));
  });
});

describe('BR-31 dev mailbox', () => {
  beforeEach(() => DEV_MAILBOX.splice(0));
  it('the console transport records mails; GET /dev/mail/:email returns them newest first with the token', async () => {
    const mail = new ConsoleMailService();
    (mail as any).log = { log: () => undefined };
    await mail.send({ to: 'A@x.test', subject: 'old', text: 'Open http://app.test/verify-email?token=aaa.bbb.ccc' });
    await mail.send({ to: 'b@x.test', subject: 'other', text: 'no link' });
    await mail.send({ to: 'a@x.test', subject: 'new', text: 'Reset: http://app.test/reset-password?token=ddd.eee&x=1' });
    const got = new DevController().mail('a@X.test');
    expect(got.map((m) => m.subject)).toEqual(['new', 'old']);
    expect(got[0]).toMatchObject({ token: 'ddd.eee', links: ['http://app.test/reset-password?token=ddd.eee&x=1'] });
    expect(got[1].token).toBe('aaa.bbb.ccc');
  });
  it('keeps only the newest 200 messages', async () => {
    const mail = new ConsoleMailService();
    (mail as any).log = { log: () => undefined };
    for (let i = 0; i < 205; i++) await mail.send({ to: 'c@x.test', subject: String(i), text: '' });
    expect(DEV_MAILBOX).toHaveLength(200);
    expect(DEV_MAILBOX[0].subject).toBe('5');
  });
});
