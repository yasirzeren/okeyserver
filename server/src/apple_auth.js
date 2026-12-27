'use strict';
const { createPublicKey, verify } = require('node:crypto');

const APPLE_ISSUER = 'https://appleid.apple.com';
const APPLE_KEYS_URL = 'https://appleid.apple.com/auth/keys';
const DEFAULT_BUNDLE_IDS = ['com.bunny101.game'];
const CACHE_TTL_MS = 60 * 60 * 1000;

let cachedKeys = null;
let cachedAt = 0;

function allowedAudiences() {
  const raw = process.env.APPLE_BUNDLE_IDS;
  if (typeof raw !== 'string' || !raw.trim()) return DEFAULT_BUNDLE_IDS;
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  return list.length > 0 ? list : DEFAULT_BUNDLE_IDS;
}

function decodeBase64Url(input) {
  return Buffer.from(input, 'base64url');
}

async function fetchAppleKeys(force = false) {
  const now = Date.now();
  if (!force && Array.isArray(cachedKeys) && now - cachedAt < CACHE_TTL_MS) {
    return cachedKeys;
  }
  const response = await fetch(APPLE_KEYS_URL, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    throw new Error(`Apple JWKS fetch failed: ${response.status}`);
  }
  const data = await response.json();
  if (!data || !Array.isArray(data.keys)) {
    throw new Error('Apple JWKS response missing keys');
  }
  cachedKeys = data.keys;
  cachedAt = now;
  return cachedKeys;
}

async function verifyAppleIdentityToken(identityToken, { keysFetcher = fetchAppleKeys, now = Date.now(), audiences } = {}) {
  if (typeof identityToken !== 'string' || identityToken.length < 32 || identityToken.length > 4096) {
    return { ok: false, message: 'Geçersiz Apple giriş belirteci.' };
  }
  const parts = identityToken.split('.');
  if (parts.length !== 3) {
    return { ok: false, message: 'Geçersiz Apple giriş belirteci biçimi.' };
  }

  let header;
  let payload;
  try {
    header = JSON.parse(decodeBase64Url(parts[0]).toString('utf8'));
    payload = JSON.parse(decodeBase64Url(parts[1]).toString('utf8'));
  } catch {
    return { ok: false, message: 'Apple giriş belirteci okunamadı.' };
  }

  if (header?.alg !== 'RS256' || typeof header?.kid !== 'string' || !header.kid) {
    return { ok: false, message: 'Desteklenmeyen Apple imza algoritması.' };
  }

  let jwk = null;
  try {
    let keys = await keysFetcher(false);
    jwk = keys.find((k) => k && k.kid === header.kid) || null;
    if (!jwk) {
      keys = await keysFetcher(true);
      jwk = keys.find((k) => k && k.kid === header.kid) || null;
    }
  } catch {
    return { ok: false, message: 'Apple doğrulama anahtarlarına ulaşılamadı.' };
  }

  if (!jwk) {
    return { ok: false, message: 'Apple doğrulama anahtarı bulunamadı.' };
  }

  let validSignature = false;
  try {
    const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8');
    const signature = decodeBase64Url(parts[2]);
    validSignature = verify('RSA-SHA256', signingInput, publicKey, signature);
  } catch {
    return { ok: false, message: 'Apple imza doğrulaması başarısız.' };
  }

  if (!validSignature) {
    return { ok: false, message: 'Apple imzası doğrulanamadı.' };
  }

  const allowed = Array.isArray(audiences) && audiences.length > 0 ? audiences : allowedAudiences();
  const nowSec = Math.floor(now / 1000);
  if (payload?.iss !== APPLE_ISSUER) {
    return { ok: false, message: 'Geçersiz Apple veren bilgisi.' };
  }
  if (typeof payload?.aud !== 'string' || !allowed.includes(payload.aud)) {
    return { ok: false, message: 'Apple belirteci bu uygulama için geçerli değil.' };
  }
  if (typeof payload?.exp !== 'number' || payload.exp <= nowSec) {
    return { ok: false, message: 'Apple giriş belirtecinin süresi dolmuş.' };
  }
  if (typeof payload?.sub !== 'string' || !payload.sub.trim()) {
    return { ok: false, message: 'Apple kullanıcı kimliği eksik.' };
  }

  const email = typeof payload.email === 'string' && payload.email.trim()
    ? payload.email.trim().toLowerCase()
    : null;
  const emailVerified = payload.email_verified === true || payload.email_verified === 'true';

  return {
    ok: true,
    sub: payload.sub.trim(),
    email,
    emailVerified,
  };
}

module.exports = { verifyAppleIdentityToken, APPLE_ISSUER };
