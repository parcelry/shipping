import jwt from 'jsonwebtoken';

export const USER_TOKEN_ISSUER = 'parcelry-core';
export const SERVICE_NAME = 'shipping';
const SERVICE_TOKEN_TTL_SECONDS = 120;

export type UserRole = 'staff' | 'merchant_admin' | 'merchant_user';
const ROLES: readonly string[] = ['staff', 'merchant_admin', 'merchant_user'];

export interface UserPrincipal {
  userId: string;
  email: string | null;
  customerId: string | null;
  role: UserRole;
}

export interface ServicePrincipal {
  service: string;
}

export class AuthError extends Error {
  constructor(
    message: string,
    public readonly code: 'unauthorized' | 'forbidden' = 'unauthorized',
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export function bearerToken(header: string | undefined): string {
  if (!header) throw new AuthError('missing Authorization header');
  const [scheme, token] = header.split(' ');
  if (!token || scheme.toLowerCase() !== 'bearer') throw new AuthError('malformed Authorization header');
  return token;
}

/** Verifies a user JWT issued by core-api. */
export function verifyUserToken(token: string, secret: string): UserPrincipal {
  let claims: jwt.JwtPayload;
  try {
    claims = jwt.verify(token, secret, { algorithms: ['HS256'], issuer: USER_TOKEN_ISSUER }) as jwt.JwtPayload;
  } catch (err) {
    throw new AuthError(`invalid token: ${(err as Error).message}`);
  }
  if (typeof claims.sub !== 'string' || claims.sub === '') throw new AuthError('token has no subject');
  if (typeof claims.exp !== 'number') throw new AuthError('token has no expiry');
  if (!ROLES.includes(claims.role)) throw new AuthError('token has an unknown role');
  const role = claims.role as UserRole;
  const customerId = typeof claims.customer_id === 'string' && claims.customer_id !== '' ? claims.customer_id : null;
  if (role !== 'staff' && !customerId) {
    throw new AuthError('merchant token without customer_id', 'forbidden');
  }
  return {
    userId: claims.sub,
    email: typeof claims.email === 'string' ? claims.email : null,
    customerId,
    role,
  };
}

/** Mints a short-lived service token for calling another Parcelry service's /internal API. */
export function mintServiceToken(secret: string, audience: string, now: Date = new Date()): string {
  const iat = Math.floor(now.getTime() / 1000);
  return jwt.sign(
    { iss: SERVICE_NAME, aud: audience, iat, exp: iat + SERVICE_TOKEN_TTL_SECONDS, scope: 'internal' },
    secret,
    { algorithm: 'HS256' },
  );
}

/** Verifies a service token presented on our own /internal API. */
export function verifyServiceToken(token: string, secret: string): ServicePrincipal {
  let claims: jwt.JwtPayload;
  try {
    claims = jwt.verify(token, secret, { algorithms: ['HS256'], audience: SERVICE_NAME }) as jwt.JwtPayload;
  } catch (err) {
    throw new AuthError(`invalid service token: ${(err as Error).message}`);
  }
  if (typeof claims.exp !== 'number') throw new AuthError('service token has no expiry');
  if (claims.scope !== 'internal') throw new AuthError('service token has wrong scope', 'forbidden');
  if (typeof claims.iss !== 'string' || claims.iss === '') throw new AuthError('service token has no issuer');
  return { service: claims.iss };
}
