import {DIAGNOSTIC_HTTP_HOOKS,type DiagnosticHttpHooks} from '../../common/http/diagnostic-http-hooks';
import { CanActivate, ExecutionContext, Injectable, Inject, Optional } from '@nestjs/common';
import type { Request } from 'express';
import { SessionFailure, SessionService, type AuthPrincipal } from '../session/session.service';

export type AuthenticatedRequest = Request & { user?: AuthPrincipal };

@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(private readonly sessions: SessionService,@Optional() @Inject(DIAGNOSTIC_HTTP_HOOKS)private readonly diagnosticHttpHooks?:DiagnosticHttpHooks) {}

  canActivate(context:ExecutionContext):Promise<boolean>{return this.diagnosticHttpHooks?this.diagnosticHttpHooks.requiredGuard(this,context):this.originalCanActivate(context);}

  /** Internal native body, captured by the private diagnostic owner. */
  async originalCanActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authorization = request.headers.authorization;
    if (!authorization || !authorization.startsWith('Bearer ')) {
      throw new SessionFailure('AUTH_UNAUTHORIZED', 401, 'Bạn cần đăng nhập để tiếp tục');
    }
    const token = authorization.slice('Bearer '.length).trim();
    if (!token) throw new SessionFailure('AUTH_UNAUTHORIZED', 401, 'Bạn cần đăng nhập để tiếp tục');
    request.user = await this.sessions.authenticate(token);
    return true;
  }
}
