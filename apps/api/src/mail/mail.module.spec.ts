const sendMail = jest.fn().mockResolvedValue({});
jest.mock('nodemailer', () => ({ createTransport: jest.fn(() => ({ sendMail })) }));
import { createTransport } from 'nodemailer';
import { createMailService } from './mail.module';
import { ConsoleMailService, SesMailService, SmtpMailService } from './mail.service';

describe('MailModule transport selection', () => {
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; jest.clearAllMocks(); });

  it('defaults to the console transport', () => {
    delete process.env.MAIL_TRANSPORT;
    expect(createMailService()).toBeInstanceOf(ConsoleMailService);
  });

  it('picks SES for MAIL_TRANSPORT=ses', () => {
    process.env.MAIL_TRANSPORT = 'ses';
    expect(createMailService()).toBeInstanceOf(SesMailService);
  });

  it('picks SMTP for MAIL_TRANSPORT=smtp and sends through nodemailer', async () => {
    Object.assign(process.env, { MAIL_TRANSPORT: 'smtp', SMTP_HOST: 'smtp.test', SMTP_PORT: '587', SMTP_USER: 'u', SMTP_PASS: 'p', MAIL_FROM: 'SW <a@test>' });
    const mail = createMailService();
    expect(mail).toBeInstanceOf(SmtpMailService);
    expect(createTransport).toHaveBeenCalledWith({ host: 'smtp.test', port: 587, secure: false, auth: { user: 'u', pass: 'p' } });
    await mail.send({ to: 'x@test', subject: 'Hi', text: 'body' });
    expect(sendMail).toHaveBeenCalledWith({ from: 'SW <a@test>', to: 'x@test', subject: 'Hi', text: 'body', html: undefined });
  });

  it('uses implicit TLS on port 465', () => {
    Object.assign(process.env, { MAIL_TRANSPORT: 'smtp', SMTP_HOST: 'smtp.test', SMTP_PORT: '465' });
    delete process.env.SMTP_USER;
    createMailService();
    expect(createTransport).toHaveBeenCalledWith(expect.objectContaining({ port: 465, secure: true, auth: undefined }));
  });
});
