import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRemoteJWKSet, jwtVerify } from 'jose';

const REQUIRED_SCOPE = 'portfolio:read';

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
}

export function createAuth() {
  const issuer = requiredEnv('AUTH0_ISSUER');
  const audience = requiredEnv('AUTH0_AUDIENCE');
  const allowedUser = requiredEnv('AUTH0_USER_ID');
  const clientId = requiredEnv('AUTH0_CLIENT_ID');

  const issuerUrl = new URL(issuer);
  const resourceUrl = new URL(audience);

  if (
    issuerUrl.protocol !== 'https:' ||
    issuer !== `${issuerUrl.origin}/`
  ) {
    throw new Error('Invalid Auth0 issuer URL');
  }

  if (
    resourceUrl.protocol !== 'https:' ||
    audience !== `${resourceUrl.origin}/mcp`
  ) {
    throw new Error('Invalid MCP resource URL');
  }

  const jwks = createRemoteJWKSet(
    new URL('.well-known/jwks.json', issuerUrl),
    {
      timeoutDuration: 5000,
      cooldownDuration: 30000,
      cacheMaxAge: 600000,
    },
  );

  const metadataUrl =
    `${resourceUrl.origin}/.well-known/oauth-protected-resource/mcp`;

  const metadata = {
    resource: audience,
    authorization_servers: [issuer],
    scopes_supported: [REQUIRED_SCOPE],
    bearer_methods_supported: ['header'],
  };

  function sendMetadata(res: ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=300',
    });

    res.end(JSON.stringify(metadata));
  }

  function reject(
    res: ServerResponse,
    status: 401 | 403,
    error?: 'invalid_token' | 'insufficient_scope',
  ): false {
    let challenge =
      `Bearer resource_metadata="${metadataUrl}", ` +
      `scope="${REQUIRED_SCOPE}"`;

    if (error) {
      challenge += `, error="${error}"`;
    }

    res.writeHead(status, {
      'Content-Type': 'application/json',
      'WWW-Authenticate': challenge,
      'Cache-Control': 'no-store',
    });

    res.end(
      JSON.stringify({
        error: error || 'unauthorized',
      }),
    );

    return false;
  }

  async function authenticate(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<boolean> {
    const authorization = req.headers.authorization;

    if (!authorization) {
      return reject(res, 401);
    }

    const match = /^Bearer ([^\s]+)$/i.exec(authorization);

    if (!match?.[1]) {
      return reject(res, 401, 'invalid_token');
    }

    try {
      const { payload } = await jwtVerify(match[1], jwks, {
        issuer,
        audience,
        algorithms: ['RS256'],
        requiredClaims: ['exp', 'iat', 'sub', 'azp'],
        clockTolerance: 5,
      });

      if (
        payload.sub !== allowedUser ||
        payload.azp !== clientId
      ) {
        return reject(res, 401, 'invalid_token');
      }

      const scopes =
        typeof payload.scope === 'string'
          ? payload.scope.split(/\s+/)
          : [];

      const permissions = Array.isArray(payload.permissions)
        ? payload.permissions
        : [];

      if (
        !scopes.includes(REQUIRED_SCOPE) ||
        !permissions.includes(REQUIRED_SCOPE)
      ) {
        return reject(res, 403, 'insufficient_scope');
      }

      return true;
    } catch {
      return reject(res, 401, 'invalid_token');
    }
  }

  return {
    authenticate,
    sendMetadata,
  };
}