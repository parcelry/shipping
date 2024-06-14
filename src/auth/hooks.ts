import { FastifyReply, FastifyRequest } from 'fastify';
import { ApiError } from '../api/errors';
import { AuthError, ServicePrincipal, UserPrincipal, bearerToken, verifyServiceToken, verifyUserToken } from './tokens';

declare module 'fastify' {
  interface FastifyRequest {
    user?: UserPrincipal;
    caller?: ServicePrincipal;
  }
}

function toApiError(err: unknown): ApiError {
  if (err instanceof AuthError) {
    return err.code === 'forbidden'
      ? new ApiError(403, 'forbidden', err.message)
      : new ApiError(401, 'unauthorized', err.message);
  }
  return new ApiError(401, 'unauthorized', 'authentication failed');
}

export function requireUser(jwtSecret: string) {
  return async function userAuth(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
    try {
      request.user = verifyUserToken(bearerToken(request.headers.authorization), jwtSecret);
    } catch (err) {
      throw toApiError(err);
    }
  };
}

export function requireService(serviceAuthSecret: string) {
  return async function serviceAuth(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
    try {
      request.caller = verifyServiceToken(bearerToken(request.headers.authorization), serviceAuthSecret);
    } catch (err) {
      throw toApiError(err);
    }
  };
}

export function requireStaff(request: FastifyRequest): UserPrincipal {
  const user = request.user;
  if (!user) throw new ApiError(401, 'unauthorized', 'authentication required');
  if (user.role !== 'staff') throw new ApiError(403, 'forbidden', 'staff role required');
  return user;
}

/** customer_id filter for the caller: null means "all tenants" (staff). */
export function tenantScope(user: UserPrincipal): string | null {
  return user.role === 'staff' ? null : user.customerId;
}
