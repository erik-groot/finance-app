// JWT for the Enable Banking API: RS256, signed with the application's private key.
import { createPrivateKey, sign } from 'node:crypto';

const MAX_TTL_SEC = 86_400; // Enable Banking rejects tokens that live longer than 24 h

function b64url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

/**
 * Build a signed JWT. Header {typ:'JWT', alg:'RS256', kid:<application id>},
 * payload {iss:'enablebanking.com', aud:'api.enablebanking.com', iat, exp}.
 */
export function signEnableBankingJwt(
  appId: string,
  privateKeyPem: string,
  nowSec: number = Math.floor(Date.now() / 1000),
  ttlSec = 3600,
): string {
  if (!appId) throw new Error('Enable Banking app-id ontbreekt');
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== 'rsa') throw new Error('De Enable Banking-sleutel moet een RSA-sleutel zijn');

  const iat = Math.floor(nowSec);
  const ttl = Math.max(60, Math.min(MAX_TTL_SEC, Math.floor(ttlSec)));
  const header = { typ: 'JWT', alg: 'RS256', kid: appId };
  const payload = { iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat, exp: iat + ttl };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  // RSA keys sign with RSASSA-PKCS1-v1_5 by default, which is what RS256 means.
  const signature = sign('sha256', Buffer.from(signingInput), key);
  return `${signingInput}.${b64url(signature)}`;
}
