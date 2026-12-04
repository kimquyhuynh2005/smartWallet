import { Global, Module } from '@nestjs/common';
import { ConsoleMailService, MailService, SesMailService, SmtpMailService } from './mail.service';

/** MAIL_TRANSPORT=console (default) | ses | smtp */
export function createMailService(): MailService {
  switch (process.env.MAIL_TRANSPORT) {
    case 'ses': return new SesMailService();
    case 'smtp': return new SmtpMailService();
    default: return new ConsoleMailService();
  }
}

@Global()
@Module({
  providers: [{ provide: MailService, useFactory: createMailService }],
  exports: [MailService],
})
export class MailModule {}
