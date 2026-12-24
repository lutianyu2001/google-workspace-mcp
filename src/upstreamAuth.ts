// src/upstreamAuth.ts
//
// What the remote mode's OAuthProxy needs to work with Google as its upstream.

import type { OAuthProxy } from 'fastmcp/auth';

/**
 * Parameters added to Google's consent URL. Google issues a refresh token only when
 * asked for offline access, and to someone who approved the app before only with
 * `prompt=consent`. Without one, the Google access token (1-hour lifetime) could
 * never be renewed and every call would fail an hour after the authorization.
 * remoteWrapper.createClients() gives the refresh token to each request's client,
 * which then renews the access token by itself.
 */
export const GOOGLE_OFFLINE_ACCESS = { access_type: 'offline', prompt: 'consent' };

/**
 * Makes the tokens the proxy issues live as long as its accessTokenTtl says. The
 * proxy prefers the upstream token's lifetime, which with Google is always an hour;
 * without one it takes its own setting.
 */
export function keepConfiguredTokenLifetime(oauthProxy: OAuthProxy): void {
  const proxy = oauthProxy as unknown as {
    config: { accessTokenTtl?: number };
    issueSwappedTokens: (clientId: string, upstream: object, ...rest: unknown[]) => unknown;
  };
  const issue = proxy.issueSwappedTokens.bind(proxy);
  proxy.issueSwappedTokens = (clientId, upstream, ...rest) =>
    issue(
      clientId,
      proxy.config.accessTokenTtl ? { ...upstream, expiresIn: 0 } : upstream,
      // Whether the client proved who it is; without it no public client could refresh.
      ...rest
    );
}
