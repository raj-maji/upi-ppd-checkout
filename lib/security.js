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
  signAccessToken,
  verifyAccessToken,
  resolveSafeStaticPath,
  isValidUtr,
  isValidEmail,
  buildUpiUri,
  RateLimiter,
};
