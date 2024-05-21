import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import { AuthError, bearerToken, mintServiceToken, verifyServiceToken, verifyUserToken } from '../../src/auth/tokens';
import { CUSTOMER_A, JWT_SECRET, SERVICE_AUTH_SECRET, serviceToken, userToken } from '../helpers/fixtures';

describe('bearerToken', () => {
  it('extracts the token', () => {
    expect(bearerToken('Bearer abc.def.ghi')).toBe('abc.def.ghi');
    expect(bearerToken('bearer abc')).toBe('abc');
  });
  it('rejects missing or malformed headers', () => {
    expect(() => bearerToken(undefined)).toThrowError(AuthError);
    expect(() => bearerToken('Basic dXNlcg==')).toThrowError(AuthError);
    expect(() => bearerToken('Bearer')).toThrowError(AuthError);
  });
});

describe('verifyUserToken', () => {
  it('accepts a core-api token', () => {
    const user = verifyUserToken(userToken({ sub: 'u1' }), JWT_SECRET);
    expect(user).toEqual({ userId: 'u1', email: 'user@merchant.example', customerId: CUSTOMER_A, role: 'merchant_admin' });
  });

  it('accepts staff without a customer', () => {
    const user = verifyUserToken(userToken({ role: 'staff', customer_id: null }), JWT_SECRET);
    expect(user.role).toBe('staff');
    expect(user.customerId).toBeNull();
  });

  it('rejects a wrong signature', () => {
    expect(() => verifyUserToken(userToken({}, 'other-secret'), JWT_SECRET)).toThrowError(/invalid token/);
  });

  it('rejects an expired token', () => {
    expect(() => verifyUserToken(userToken({}, JWT_SECRET, -10), JWT_SECRET)).toThrowError(/expired/);
  });

  it('rejects a token from another issuer', () => {
    expect(() => verifyUserToken(userToken({ iss: 'someone-else' }), JWT_SECRET)).toThrowError(/issuer/);
  });

  it('rejects a token without expiry', () => {
    const token = jwt.sign({ sub: 'u1', role: 'staff', iss: 'parcelry-core' }, JWT_SECRET, { algorithm: 'HS256' });
    expect(() => verifyUserToken(token, JWT_SECRET)).toThrowError(/expiry/);
  });

  it('rejects unsigned and wrong-algorithm tokens', () => {
    const none = jwt.sign({ sub: 'u1', role: 'staff', iss: 'parcelry-core' }, '', { algorithm: 'none' });
    expect(() => verifyUserToken(none, JWT_SECRET)).toThrowError(AuthError);
    const hs512 = jwt.sign({ sub: 'u1', role: 'staff', iss: 'parcelry-core' }, JWT_SECRET, { algorithm: 'HS512', expiresIn: 60 });
    expect(() => verifyUserToken(hs512, JWT_SECRET)).toThrowError(AuthError);
  });

  it('rejects unknown roles', () => {
    expect(() => verifyUserToken(userToken({ role: 'superuser' }), JWT_SECRET)).toThrowError(/role/);
  });

  it('refuses a merchant token without customer_id', () => {
    try {
      verifyUserToken(userToken({ role: 'merchant_user', customer_id: null }), JWT_SECRET);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(AuthError);
      expect((err as AuthError).code).toBe('forbidden');
    }
  });

  it('does not accept a service token as a user token', () => {
    expect(() => verifyUserToken(serviceToken({}, JWT_SECRET), JWT_SECRET)).toThrowError(AuthError);
  });
});

describe('service tokens', () => {
  it('mints tokens the target service can verify', () => {
    const now = new Date('2026-06-01T12:00:00Z');
    const claims = jwt.decode(mintServiceToken(SERVICE_AUTH_SECRET, 'core-api', now)) as jwt.JwtPayload;
    expect(claims).toMatchObject({ iss: 'shipping', aud: 'core-api', scope: 'internal' });
    expect(claims.iat).toBe(Math.floor(now.getTime() / 1000));
    expect(claims.exp! - claims.iat!).toBeLessThanOrEqual(300);
    expect(claims.exp! - claims.iat!).toBeGreaterThan(0);
  });

  it('verifies a token addressed to shipping', () => {
    expect(verifyServiceToken(serviceToken(), SERVICE_AUTH_SECRET)).toEqual({ service: 'core-api' });
  });

  it('rejects a token for another audience', () => {
    expect(() => verifyServiceToken(serviceToken({ aud: 'inventory' }), SERVICE_AUTH_SECRET)).toThrowError(/audience/);
  });

  it('rejects a token with the wrong scope', () => {
    expect(() => verifyServiceToken(serviceToken({ scope: 'public' }), SERVICE_AUTH_SECRET)).toThrowError(/scope/);
  });

  it('rejects a token signed with the user secret', () => {
    expect(() => verifyServiceToken(serviceToken({}, JWT_SECRET), SERVICE_AUTH_SECRET)).toThrowError(AuthError);
  });

  it('rejects tokens we minted for someone else', () => {
    expect(() => verifyServiceToken(mintServiceToken(SERVICE_AUTH_SECRET, 'inventory'), SERVICE_AUTH_SECRET)).toThrowError(AuthError);
  });
});
