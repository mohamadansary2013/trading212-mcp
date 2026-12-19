//
import {
  generateKeyPair,
  exportJWK,
  SignJWT,
} from 'jose';

const issuer = 'https://test.invalid/';
const audience = 'https://example.invalid/mcp';
const userId = 'auth0|authorised-user';
const clientId = 'test-client';
const permission = 'portfolio:read';

process.env.AUTH0_ISSUER = issuer;
process.env.AUTH0_AUDIENCE = audience;
process.env.AUTH0_USER_ID = userId;
process.env.AUTH0_CLIENT_ID = clientId;

console.log('Generating temporary signing keys...');

const trusted = await generateKeyPair('RS256');
const untrusted = await generateKeyPair('RS256');

const jwk = await exportJWK(trusted.publicKey);

jwk.kid = 'test-key';
jwk.alg = 'RS256';
jwk.use = 'sig';

// Simulate Auth0 public signing key discovery
globalThis.fetch = async (input) => {
  const url = typeof input === 'string'
    ? input
    : input.url ?? input.href;

  if (url !== issuer + '.well-known/jwks.json') {
    throw new Error('Unexpected network request');
  }

  return Response.json({
    keys: [jwk],
  });
};

const { createAuth } = await import('./src/auth.ts');
const auth = createAuth();

let passed = 0;
let failed = 0;

async function makeToken(
  overrides = {},
  key = trusted.privateKey,
) {
  const now = Math.floor(Date.now() / 1000);

  return new SignJWT({
    iss: issuer,
    aud: audience,
    sub: userId,
    azp: clientId,
    scope: permission,
    permissions: [permission],
    iat: now,
    exp: now + 3600,
    ...overrides,
  })
    .setProtectedHeader({
      alg: 'RS256',
      kid: 'test-key',
    })
    .sign(key);
}

async function check(name, token, expected) {
  let status = 0;

  const req = {
    headers: {
      authorization: `Bearer ${token}`,
    },
  };

  const res = {
    writeHead(code) {
      status = code;
    },
    end() {},
  };

  const accepted = await auth.authenticate(req, res);

  const success = expected === 200
    ? accepted === true && status === 0
    : accepted === false && status === expected;

  if (success) {
    console.log(`PASS: ${name}`);
    passed++;
  } else {
    console.log(`FAIL: ${name}`);
    console.log(`Expected ${expected}, received ${status}`);
    failed++;
  }
}

await check(
  'Correct authorised user',
  await makeToken(),
  200,
);

await check(
  'Different user',
  await makeToken({ sub: 'auth0|other-user' }),
  401,
);

await check(
  'Incorrect application',
  await makeToken({ azp: 'wrong-client' }),
  401,
);

await check(
  'Expired token',
  await makeToken({
    exp: Math.floor(Date.now() / 1000) - 600,
  }),
  401,
);

await check(
  'Incorrect audience',
  await makeToken({ aud: 'https://other.invalid' }),
  401,
);

await check(
  'Incorrect issuer',
  await makeToken({ iss: 'https://other.invalid/' }),
  401,
);

await check(
  'Missing permission',
  await makeToken({ permissions: [] }),
  403,
);

await check(
  'Missing scope',
  await makeToken({ scope: '' }),
  403,
);

await check(
  'Invalid signature',
  await makeToken({}, untrusted.privateKey),
  401,
);

await check(
  'Missing expiration',
  await makeToken({ exp: undefined }),
  401,
);

await check(
  'Future activation time',
  await makeToken({
    nbf: Math.floor(Date.now() / 1000) + 600,
  }),
  401,
);

console.log('========================');
console.log(`PASSED: ${passed}`);
console.log(`FAILED: ${failed}`);
console.log('========================');

if (failed > 0) {
  console.log('AUTHENTICATION TESTS FAILED');
  process.exitCode = 1;
} else {
  console.log('ALL AUTHENTICATION TESTS PASSED');
}