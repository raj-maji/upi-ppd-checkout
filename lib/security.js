'use strict';

const crypto = require('node:crypto');
const path = require('node:path');

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function hmacSha256Hex(payload, secret) {
  return crypto.createHmac('sha256', String(secret)).update(payload).digest('hex');
}

function safeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const normalizedA = a.trim().toLowerCase();
  const normalizedB = b.trim().toLowerCase();
  if (!/^[a-f0-9]+$/.test(normalizedA) || !/^[a-f0-9]+$/.test(normalizedB)) return false;
  if (normalizedA.length !== normalizedB.length) return false;
  const bufA = Buffer.from(normalizedA, 'hex');
  const bufB = Buffer.from(normalizedB, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function generateOrderId() {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `PPD-${y}${m}${d}-${rand}`;
}

function generateOrderAccessKey() {
  return crypto.randomBytes(24).toString('hex');
}

function generateUserId() {
  return `USR-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
}

function scryptAsync(password, saltBuffer) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      String(password),
      saltBuffer,
      64,
      { N: 16384, r: 8, p: 1 },
      (err, derivedKey) => {
        if (err) return reject(err);
        resolve(derivedKey);
      }
    );
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(password, salt);
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, saltHex, hashHex] = parts;
  if (!/^[a-f0-9]+$/i.test(saltHex) || !/^[a-f0-9]+$/i.test(hashHex)) return false;
  try {
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    const derived = await scryptAsync(password, salt);
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function signSessionToken({ domain, payload, secret, ttlSeconds }) {
  const nowSec = Math.floor(Date.now() / 1000);
  const exp = nowSec + ttlSeconds;
  const fullPayload = Object.assign({}, payload, { iat: nowSec, exp });
  const payloadB64 = Buffer.from(JSON.stringify(fullPayload), 'utf8').toString('base64url');
  const key = `${domain}:${secret}`;
  const sig = crypto.createHmac('sha256', key).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifySessionToken({ domain, token, secret }) {
  if (typeof token !== 'string' || !token) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const key = `${domain}:${secret}`;
  const expectedSig = crypto.createHmac('sha256', key).update(payloadB64).digest('base64url');
  if (!safeEqualString(sigB64, expectedSig)) return null;

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload.exp !== 'number') return null;
  if (payload.exp <= Math.floor(Date.now() / 1000)) return null;
  return payload;
}

function parseCookies(req) {
  const header = String((req.headers && req.headers.cookie) || '');
  const cookies = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(rawVal);
    } catch {
      cookies[name] = rawVal;
    }
  }
  return cookies;
}

function buildSetCookie({ name, value, maxAgeSeconds, sameSite = 'Lax', secure = false }) {
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `SameSite=${sameSite}`,
  ];
  if (typeof maxAgeSeconds === 'number') {
    attrs.push(`Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`);
  }
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

function buildClearCookie({ name, sameSite = 'Lax', secure = false }) {
  return buildSetCookie({ name, value: '', maxAgeSeconds: 0, sameSite, secure });
}

function isSafeCsrfRequest(req) {
  const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (fetchSite === 'cross-site') return false;

  const origin = String(req.headers.origin || '').trim();
  if (!origin) return true;
  if (origin === 'null') return false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const requestHost = String(req.headers.host || '').trim().toLowerCase();
    if (!requestHost) return false;
    return originHost === requestHost;
  } catch {
    return false;
  }
}

function signAccessToken({ orderId, secret, ttlSeconds }) {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const nonce = crypto.randomBytes(8).toString('hex');
  const payloadObj = { oid: orderId, exp, n: nonce };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
  return {
    token: `${payloadB64}.${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

function verifyAccessToken(token, secret) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = crypto.createHmac('sha256', secret).update(payloadB64).digest('base64url');
  if (!safeEqualString(sigB64, expectedSig)) return null;

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }

  if (!payload || typeof payload.oid !== 'string' || typeof payload.exp !== 'number') {
    return null;
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.exp <= nowSec) return null;

  return { orderId: payload.oid, exp: payload.exp };
}

function resolveSafeStaticPath(baseDir, requestPathname) {
  if (typeof requestPathname !== 'string' || requestPathname.includes('\0')) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(requestPathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;

  const segments = decoded.split('/').filter(Boolean);
  if (segments.some((seg) => seg === '..' || seg === '.' || seg.startsWith('.'))) {
    return null;
  }

  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return resolvedTarget;
}

function isValidUtr(utr) {
  return typeof utr === 'string' && /^\d{12}$/.test(utr);
}

function isValidEmail(email) {
  if (typeof email !== 'string') return false;
  if (email.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function buildUpiUri({ upiId, merchantName, amountInr, orderId }) {
  const params = new URLSearchParams({
    pa: upiId,
    pn: merchantName.slice(0, 50),
    am: Number(amountInr).toFixed(2),
    cu: 'INR',
    tn: `Order ${orderId}`.slice(0, 50),
    tr: orderId,
  });
  return `upi://pay?${params.toString().replace(/\+/g, '%20').replace(/%40/gi, '@')}`;
}

class RateLimiter {
  constructor({ windowMs, max }) {
    this.windowMs = windowMs;
    this.max = max;
    this.hits = new Map();
    this.lastSweep = Date.now();
  }

  _sweep(now) {
    if (now - this.lastSweep < this.windowMs) return;
    this.lastSweep = now;
    for (const [key, entry] of this.hits.entries()) {
      if (entry.resetAt <= now) this.hits.delete(key);
    }
  }

  consume(key) {
    const now = Date.now();
    this._sweep(now);
    let entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + this.windowMs };
      this.hits.set(key, entry);
    }
    entry.count += 1;
    return {
      allowed: entry.count <= this.max,
      remaining: Math.max(0, this.max - entry.count),
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
}

module.exports = {
  sha256Hex,
  hmacSha256Hex,
  safeEqualString,
  safeEqualHex,
  generateOrderId,
  generateOrderAccessKey,
  generateUserId,
  hashPassword,
  verifyPassword,
  signSessionToken,
  verifySessionToken,
  parseCookies,
  buildSetCookie,
  buildClearCookie,
  isSafeCsrfRequest,
  signAccessToken,
  verifyAccessToken,
  resolveSafeStaticPath,
  isValidUtr,
  isValidEmail,
  buildUpiUri,
  RateLimiter,
};
