import {
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthService, SessionUser } from './auth.service';
import { GoogleSessionGuard } from './google-session.guard';

@Injectable()
export class MediaOwnerGuard extends GoogleSessionGuard {
  constructor(private readonly auth: AuthService) {
    super(auth);
  }

  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    http.getResponse<Response>().set('Cache-Control', 'private, no-store');
    if (!super.canActivate(context)) return false;
    const { user } = http.getRequest<Request & { user: SessionUser }>();
    if (!this.auth.isMediaOwner(user)) {
      throw new ForbiddenException('Media owner access required');
    }
    return true;
  }
}
