import { Injectable, Logger } from '@nestjs/common';
import { SESClient, SendEmailCommand } from '@aws-sdk/client-ses';
import { createTransport, type Transporter } from 'nodemailer';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/** Mail transport interface (abstract class so it can be a Nest DI token). */
export abstract class MailService {
  abstract send(msg: MailMessage): Promise<void>;
}

/** BR-31: the last messages the console transport "sent", read by GET /dev/mail/:email (never filled in production). */
export const DEV_MAILBOX: (MailMessage & { sentAt: string })[] = [];
const DEV_MAILBOX_SIZE = 200;

/** Local dev: prints the email (including verification/reset links) to the API log. */
@Injectable()
export class ConsoleMailService extends MailService {
  private log = new Logger('Mail');
  async send(msg: MailMessage) {
    this.log.log(`\n--- EMAIL to ${msg.to} ---\nSubject: ${msg.subject}\n${msg.text}\n--------------------------`);
    if (process.env.NODE_ENV !== 'production') {
      DEV_MAILBOX.push({ ...msg, sentAt: new Date().toISOString() });
      if (DEV_MAILBOX.length > DEV_MAILBOX_SIZE) DEV_MAILBOX.splice(0, DEV_MAILBOX.length - DEV_MAILBOX_SIZE);
    }
  }
}

/** Production: AWS SES. Credentials via the default AWS provider chain (IAM role). */
@Injectable()
export class SesMailService extends MailService {
  private ses = new SESClient({ region: process.env.AWS_REGION ?? process.env.S3_REGION ?? 'ap-southeast-1' });
  async send(msg: MailMessage) {
    await this.ses.send(
      new SendEmailCommand({
        Source: process.env.MAIL_FROM!,
        Destination: { ToAddresses: [msg.to] },
        Message: {
          Subject: { Data: msg.subject, Charset: 'UTF-8' },
          Body: { Text: { Data: msg.text, Charset: 'UTF-8' }, ...(msg.html ? { Html: { Data: msg.html, Charset: 'UTF-8' } } : {}) },
        },
      }),
    );
  }
}

/** Small deployments: any SMTP relay (Gmail app password, Brevo, ...). SMTP_HOST/PORT/USER/PASS + MAIL_FROM. */
@Injectable()
export class SmtpMailService extends MailService {
  private transport: Transporter;
  constructor() {
    super();
    const port = Number(process.env.SMTP_PORT ?? 587);
    this.transport = createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465, // 587 upgrades with STARTTLS
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    });
  }
  async send(msg: MailMessage) {
    await this.transport.sendMail({ from: process.env.MAIL_FROM, to: msg.to, subject: msg.subject, text: msg.text, html: msg.html });
  }
}
