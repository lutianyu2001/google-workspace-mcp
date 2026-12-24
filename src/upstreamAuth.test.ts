import { createHash } from 'node:crypto';
import { MemoryTokenStorage, OAuthProxy } from 'fastmcp/auth';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GOOGLE_OFFLINE_ACCESS, keepConfiguredTokenLifetime } from './upstreamAuth.js';

const REDIRECT_URI = 'https://claude.ai/api/mcp/auth_callback';
const THIRTY_DAYS = 2592000;

/** The proxy as src/index.ts builds it, answered by a made-up Google token endpoint. */
function buildProxy(): OAuthProxy {
  vi.stubGlobal('fetch', async () =>
    Response.json({
      access_token: 'google-access',
      refresh_token: 'google-refresh',
      expires_in: 3600,
      scope: 'openid email',
      token_type: 'Bearer',
    })
  );
  const proxy = new OAuthProxy({
    upstreamAuthorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    upstreamTokenEndpoint: 'https://oauth2.googleapis.com/token',
    upstreamClientId: 'test-client-id',
    upstreamClientSecret: 'test-secret',
    baseUrl: 'https://example.com',
    scopes: ['openid', 'email'],
    extraAuthorizationParams: GOOGLE_OFFLINE_ACCESS,
    allowedRedirectUriPatterns: ['https://claude.ai/*'],
    jwtSigningKey: '0'.repeat(64),
    encryptionKey: '0'.repeat(64),
    consentRequired: false,
    accessTokenTtl: THIRTY_DAYS,
    refreshTokenTtl: THIRTY_DAYS,
    tokenStorage: new MemoryTokenStorage(),
  });
  keepConfiguredTokenLifetime(proxy);
  return proxy;
}

const locationOf = (response: Response) => new URL(response.headers.get('Location')!);

/** Registers a client without a secret, as Claude does, and sends it to Google. */
async function authorize(proxy: OAuthProxy) {
  const verifier = 'v'.repeat(64);
  const { client_id } = await proxy.registerClient({
    redirect_uris: [REDIRECT_URI],
    token_endpoint_auth_method: 'none',
  });
  const consentUrl = locationOf(
    await proxy.authorize({
      client_id,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    })
  );
  return { client_id, consentUrl, verifier };
}

describe('the OAuth proxy in front of Google', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks Google for offline access', async () => {
    const { consentUrl } = await authorize(buildProxy());

    expect(consentUrl.origin + consentUrl.pathname).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth'
    );
    expect(consentUrl.searchParams.get('access_type')).toBe('offline');
    expect(consentUrl.searchParams.get('prompt')).toBe('consent');
    expect(consentUrl.searchParams.get('client_id')).toBe('test-client-id');
  });

  it('issues tokens for the configured lifetime, which a client without a secret can refresh', async () => {
    const proxy = buildProxy();
    const { client_id, consentUrl, verifier } = await authorize(proxy);
    const state = consentUrl.searchParams.get('state')!;
    const back = locationOf(
      await proxy.handleCallback(
        new Request(`https://example.com/oauth/callback?code=google-code&state=${state}`)
      )
    );

    const issued = await proxy.exchangeAuthorizationCode({
      grant_type: 'authorization_code',
      client_id,
      code: back.searchParams.get('code')!,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
    });
    expect(issued.expires_in).toBe(THIRTY_DAYS);

    const refreshed = await proxy.exchangeRefreshToken({
      grant_type: 'refresh_token',
      client_id,
      refresh_token: issued.refresh_token!,
    });
    expect(refreshed.access_token).toBeTruthy();
  });
});
