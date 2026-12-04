import { Controller, Get, Module, NotFoundException, Param } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { DEV_MAILBOX } from '../mail/mail.service';

/** Dev endpoints exist only outside production (see AppModule) and only when DEV_ENDPOINTS is not "off". */
export const devEndpointsEnabled = () => process.env.NODE_ENV !== 'production' && process.env.DEV_ENDPOINTS !== 'off';

const LINK = /https?:\/\/\S+/g;
const TOKEN = /[?&]token=([^\s&]+)/;

/**
 * BR-31: lets E2E tests read the verification / reset e-mails that the console transport would only log.
 * Served at /dev/mail/:email (outside /api/v1, not in the OpenAPI contract), newest first.
 * Empty when MAIL_TRANSPORT=ses: only the console transport records messages.
 */
@ApiExcludeController()
@Controller('dev')
export class DevController {
  @Get('mail/:email')
  mail(@Param('email') email: string) {
    if (!devEndpointsEnabled()) throw new NotFoundException(); // belt and braces: the module is not even loaded in production
    const to = email.trim().toLowerCase();
    return DEV_MAILBOX.filter((m) => m.to.toLowerCase() === to)
      .slice()
      .reverse()
      .map((m) => {
        const links = m.text.match(LINK) ?? [];
        const token = links.map((l) => TOKEN.exec(l)?.[1]).find(Boolean) ?? null;
        return { to: m.to, subject: m.subject, text: m.text, links, token, sentAt: m.sentAt };
      });
  }
}

@Module({ controllers: [DevController] })
export class DevModule {}
