import { createSign } from 'node:crypto';
import { BillingError, GOOGLE_PACKAGE, verifyGoogleSandboxPurchase } from './billing-policy';

interface PublisherCredentials { email: string; privateKey: string }
const scope = 'https://www.googleapis.com/auth/androidpublisher';
const tokenUrl = 'https://oauth2.googleapis.com/token';

function jwtPart(input: object): string { return Buffer.from(JSON.stringify(input)).toString('base64url'); }

export function makePlayPublisher(creds: PublisherCredentials, fetcher: typeof fetch = fetch) {
  let access: { token: string; expires: number } | null = null;
  async function accessToken(): Promise<string> {
    if (access && access.expires > Date.now() + 30_000) return access.token;
    const iat = Math.floor(Date.now() / 1000);
    const data = [
      jwtPart({ alg: 'RS256', typ: 'JWT' }),
      jwtPart({ iss: creds.email, scope, aud: tokenUrl, iat, exp: iat + 600 }),
    ].join('.');
    const signature = createSign('RSA-SHA256').update(data).end().sign(creds.privateKey, 'base64url');
    const response = await fetcher(tokenUrl, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: data + '.' + signature }),
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) throw new BillingError('publisher_credentials_unavailable', 503);
    const token = await response.json();
    if (typeof token.access_token !== 'string' || typeof token.expires_in !== 'number') {
      throw new BillingError('publisher_credentials_unavailable', 503);
    }
    access = { token: token.access_token, expires: Date.now() + token.expires_in * 1000 };
    return access.token;
  }
  const base = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/' + GOOGLE_PACKAGE + '/purchases/';
  async function purchaseRequest(url: string, method: 'GET' | 'POST') {
    return fetcher(base + url, {
      method,
      headers: { Authorization: 'Bearer ' + await accessToken(), ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
      ...(method === 'POST' ? { body: '{}' } : {}),
      signal: AbortSignal.timeout(4000),
    });
  }
  return {
    async verify(token: string, expected: Parameters<typeof verifyGoogleSandboxPurchase>[1]) {
      const response = await purchaseRequest('subscriptionsv2/tokens/' + encodeURIComponent(token), 'GET');
      if ([400, 404, 410].includes(response.status)) throw new BillingError('purchase_not_found', 400);
      if (!response.ok) throw new BillingError('publisher_unavailable', 503);
      return verifyGoogleSandboxPurchase(await response.json(), expected);
    },
    async acknowledge(token: string, productId: string) {
      const response = await purchaseRequest('subscriptions/' + encodeURIComponent(productId) + '/tokens/' + encodeURIComponent(token) + ':acknowledge', 'POST');
      if (!response.ok) throw new BillingError('acknowledgement_unavailable', 503);
    },
  };
}
