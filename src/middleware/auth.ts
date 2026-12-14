import { Request, Response, NextFunction } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { config } from '../config';

const keycloakKeys = createRemoteJWKSet(new URL(config.jwksUri));
const ALLOWED_ROLES = ['guest', 'player', 'host'];

export interface AuthUser {
  sub: string;
  roles: string[];
  username?: string;
}

class ForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForbiddenError';
  }
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export async function verifyKeycloakToken(token: string): Promise<AuthUser> {
  const result = await jwtVerify(token, keycloakKeys, 
  { issuer: config.jwtIssuer }); 

  const payload = result.payload;
  const userId = payload.sub;
  const realmAccess = payload.realm_access as { roles?: string[] } | undefined;
  const roles = realmAccess?.roles ?? [];

 if (!userId) {
    throw new Error('Token missing subject (sub)');
  }

  const isAllowed = roles.some((role) => ALLOWED_ROLES.includes(role));
  
  if (!isAllowed) {
    throw new ForbiddenError('User does not have an allowed role');
  }

  return {
    sub: userId,
    roles,
    username:
      typeof payload.preferred_username === 'string'
        ? payload.preferred_username
        : undefined,
  };
}

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;

 if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Bearer token' });
    return;
  }

  const token = authHeader.replace('Bearer ', '');

  try {
    req.user = await verifyKeycloakToken(token);
    next();
  } catch (error) {
    console.error('Auth error:', error);
    if (error instanceof ForbiddenError) {
      res.status(403).json({ error: error.message });
    return;
  }
    res.status(401).json({ error: 'Invalid or unauthorized token' });
  }
}