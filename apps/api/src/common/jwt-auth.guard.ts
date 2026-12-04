import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

export interface AuthUser {
  id: string;
  role: 'USER' | 'ADMIN';
  /** id of the refresh-token row issued together with this access token = the session (BR-05). Absent on old tokens. */
  sid?: string;
}

/** Bearer-JWT auth via Passport. req.user is the ONLY source of user_id. */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {}
