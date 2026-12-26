'use strict';

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const crypto = require('node:crypto');
const config = require('./lib/config');
const OrderStore = require('./lib/store');
const {
  sha256Hex,
  safeEqualString,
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
} = require('./lib/security');
const {
  createRazorpayOrder,
  fetchRazorpayPayment,
  verifyPaymentSignature,
  verifyWebhookSignature,
} = require('./lib/razorpay');
const { buildSamplePdf } = require('./lib/sample-pdf');

let QRCode = null;
try {
  QRCode = require('qrcode');
} catch {
  QRCode = null;
}

const PDFJS_FILES = Object.freeze({
  '/vendor/pdfjs/pdf.min.mjs': path.join(config.rootDir, 'node_modules', 'pdfjs-dist', 'build', 'pdf.min.mjs'),
  '/vendor/pdfjs/pdf.worker.min.mjs': path.join(
    config.rootDir,
    'node_modules',
    'pdfjs-dist',
    'build',
    'pdf.worker.min.mjs'
  ),
});

async function hasPdfJsInstalled() {
  try {
    const [m, w] = await Promise.all([
      fsp.stat(PDFJS_FILES['/vendor/pdfjs/pdf.min.mjs']),
      fsp.stat(PDFJS_FILES['/vendor/pdfjs/pdf.worker.min.mjs']),
    ]);
    return m.isFile() && w.isFile();
  } catch {
    return false;
  }
}

async function hasProtectedDocFile() {
  try {
    const stat = await fsp.stat(config.protectedDocPath);
    return stat.isFile();
  } catch {
    return false;
  }
}

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.woff2': 'font/woff2',
});

const ORDER_ID_REGEX = /^PPD-\d{8}-[A-F0-9]{8}$/;
const USER_COOKIE_NAME = 'ppd_user_session';
const ADMIN_COOKIE_NAME = 'ppd_admin_session';

const store = new OrderStore(config.ordersFile);
let dummyPasswordHash = '';

const orderCreateLimiter = new RateLimiter({ windowMs: 15 * 60 * 1000, max: 25 });
const authRegisterLimiter = new RateLimiter({ windowMs: 15 * 60 * 1000, max: 12 });
const authLoginLimiter = new RateLimiter({ windowMs: 15 * 60 * 1000, max: 25 });
const utrSubmitLimiter = new RateLimiter({ windowMs: 15 * 60 * 1000, max: 20 });
const gatewayVerifyLimiter = new RateLimiter({ windowMs: 15 * 60 * 1000, max: 20 });
const statusLimiter = new RateLimiter({ windowMs: 5 * 60 * 1000, max: 180 });
const qrLimiter = new RateLimiter({ windowMs: 5 * 60 * 1000, max: 60 });
const adminAuthFailTracker = new Map();
const userAuthFailTracker = new Map();
let lastAdminSweep = Date.now();
let lastUserSweep = Date.now();

function getClientIp(req) {
  if (config.trustProxy) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').trim();
    if (forwarded) {
      const parts = forwarded.split(',').map((part) => part.trim()).filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1];
    }
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function checkAdminFailuresBlocked(ip) {
  const entry = adminAuthFailTracker.get(ip);
  if (!entry) return null;
  if (entry.resetAt <= Date.now()) {
    adminAuthFailTracker.delete(ip);
    return null;
  }
  if (entry.count >= 10) {
    return Math.max(1, Math.ceil((entry.resetAt - Date.now()) / 1000));
  }
  return null;
}

function recordAdminFailure(ip) {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  if (now - lastAdminSweep >= windowMs || adminAuthFailTracker.size > 5000) {
    lastAdminSweep = now;
    for (const [k, v] of adminAuthFailTracker.entries()) {
      if (v.resetAt <= now) adminAuthFailTracker.delete(k);
    }
  }
  let entry = adminAuthFailTracker.get(ip);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowMs };
    adminAuthFailTracker.set(ip, entry);
  }
  entry.count += 1;
}

function clearAdminFailures(ip) {
  adminAuthFailTracker.delete(ip);
}

function checkUserFailuresBlocked(ip) {
  const entry = userAuthFailTracker.get(ip);
  if (!entry) return null;
  if (entry.resetAt <= Date.now()) {
    userAuthFailTracker.delete(ip);
    return null;
  }
  if (entry.count >= 12) {
    return Math.max(1, Math.ceil((entry.resetAt - Date.now()) / 1000));
  }
  return null;
}

function recordUserFailure(ip) {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  if (now - lastUserSweep >= windowMs || userAuthFailTracker.size > 5000) {
    lastUserSweep = now;
    for (const [k, v] of userAuthFailTracker.entries()) {
      if (v.resetAt <= now) userAuthFailTracker.delete(k);
    }
  }
  let entry = userAuthFailTracker.get(ip);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + windowMs };
    userAuthFailTracker.set(ip, entry);
  }
  entry.count += 1;
}

function clearUserFailures(ip) {
  userAuthFailTracker.delete(ip);
}

function sanitizeUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    createdAt: user.createdAt,
  };
}

async function getAuthenticatedUser(req) {
  const cookies = parseCookies(req);
  const rawToken = cookies[USER_COOKIE_NAME];
  if (!rawToken) return null;
  const payload = verifySessionToken({
    domain: 'user_session',
    token: rawToken,
    secret: config.tokenSecret,
  });
  if (!payload || payload.role !== 'user' || typeof payload.uid !== 'string') return null;
  const user = await store.getUserById(payload.uid);
  if (!user) return null;
  if ((user.sessionVersion || 1) !== payload.ver) return null;
  return user;
}

function getAuthenticatedAdminSession(req) {
  if (!config.adminEnabled) return null;
  const cookies = parseCookies(req);
  const rawToken = cookies[ADMIN_COOKIE_NAME];
  if (!rawToken) return null;
  const payload = verifySessionToken({
    domain: 'admin_session',
    token: rawToken,
    secret: config.tokenSecret,
  });
  if (!payload || payload.role !== 'admin' || typeof payload.ver !== 'string') return null;
  if (!safeEqualString(payload.ver, config.adminSessionFingerprint)) return null;
  return payload;
}

function requireSafeCsrf(req, res) {
  if (!isSafeCsrfRequest(req)) {
    sendJson(res, 403, { error: 'Cross-site request blocked.' });
    return false;
  }
  return true;
}

function setSecurityHeaders(res, { isContent = false } = {}) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', isContent ? 'no-referrer' : 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), display-capture=()');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (isContent) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
  }

  if (config.paymentMode === 'razorpay') {
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self' https://checkout.razorpay.com",
        "worker-src 'self' blob:",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: https://cdn.razorpay.com",
        "frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com",
        "connect-src 'self' https://api.razorpay.com https://lumberjack.razorpay.com",
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'self'",
        "form-action 'self'",
      ].join('; ')
    );
  } else {
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "worker-src 'self' blob:",
        "style-src 'self'",
        "img-src 'self' data:",
        "frame-src 'self'",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'self'",
        "form-action 'self'",
      ].join('; ')
    );
  }

  if (config.isProduction) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

function sendJson(res, statusCode, data, extraHeaders = {}) {
  setSecurityHeaders(res);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [key, value] of Object.entries(extraHeaders)) {
    res.setHeader(key, value);
  }
  res.end(JSON.stringify(data));
}

function sendRateLimited(res, retryAfterSeconds) {
  sendJson(
    res,
    429,
    { error: 'Too many requests. Please try again shortly.' },
    { 'Retry-After': String(retryAfterSeconds) }
  );
}

function readRawBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        const err = new Error('Request body too large');
        err.statusCode = 413;
        req.resume();
        return reject(err);
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

async function readJsonBody(req, maxBytes = 16384) {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    const err = new Error('Expected Content-Type: application/json');
    err.statusCode = 415;
    throw err;
  }
  const raw = await readRawBody(req, maxBytes);
  if (raw.length === 0) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    const err = new Error('Invalid JSON payload');
    err.statusCode = 400;
    throw err;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const err = new Error('JSON body must be an object');
    err.statusCode = 400;
    throw err;
  }
  return parsed;
}

async function findCustomQrFile() {
  for (const candidate of config.customQrPaths) {
    try {
      const stat = await fsp.stat(candidate);
      if (stat.isFile()) {
        return {
          filePath: candidate,
          publicUrl: `/assets/${path.basename(candidate)}`,
        };
      }
    } catch {
      // Try next extension
    }
  }
  return null;
}

async function hasCustomContentFile() {
  try {
    const stat = await fsp.stat(config.contentFilePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

function createAccessGrant(orderId) {
  const { token, expiresAt } = signAccessToken({
    orderId,
    secret: config.tokenSecret,
    ttlSeconds: config.accessTokenTtlSeconds,
  });
  return {
    accessToken: token,
    expiresAt,
    viewerInfoUrl: '/api/content/info',
    documentUrl: '/api/content/document',
    inlinePdfUrl: `/api/content?token=${encodeURIComponent(token)}#toolbar=0&navpanes=0&view=FitH`,
  };
}

function sanitizeOrderForBuyer(order) {
  return {
    id: order.id,
    status: order.status,
    paymentMode: order.paymentMode,
    productName: order.productName,
    amountInr: order.amountPaise / 100,
    amountPaise: order.amountPaise,
    currency: order.currency,
    buyerName: order.buyerName || '',
    email: order.email || '',
    submittedUtr: order.submittedUtr || '',
    paymentRef: order.paymentRef || '',
    rejectionReason: order.rejectionReason || '',
    createdAt: order.createdAt,
    utrSubmittedAt: order.utrSubmittedAt || null,
    verifiedAt: order.verifiedAt || null,
  };
}

function sanitizeOrderForAdmin(order) {
  return {
    id: order.id,
    status: order.status,
    paymentMode: order.paymentMode,
    productName: order.productName,
    amountInr: order.amountPaise / 100,
    amountPaise: order.amountPaise,
    currency: order.currency,
    buyerName: order.buyerName || '',
    email: order.email || '',
    submittedUtr: order.submittedUtr || '',
    gatewayOrderId: order.gatewayOrderId || '',
    paymentRef: order.paymentRef || '',
    rejectionReason: order.rejectionReason || '',
    adminNote: order.adminNote || '',
    verifiedBy: order.verifiedBy || '',
    createdAt: order.createdAt,
    utrSubmittedAt: order.utrSubmittedAt || null,
    verifiedAt: order.verifiedAt || null,
    history: Array.isArray(order.history) ? order.history : [],
  };
}

function sanitizeShortText(value, maxLen) {
  return String(value || '')
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .trim()
    .slice(0, maxLen);
}

async function requireOrderAccess(req, res, orderId) {
  if (!ORDER_ID_REGEX.test(orderId)) {
    sendJson(res, 400, { error: 'Invalid order ID format.' });
    return null;
  }
  const order = await store.getOrder(orderId);
  if (!order) {
    sendJson(res, 404, { error: 'Order not found.' });
    return null;
  }

  const user = await getAuthenticatedUser(req);
  if (user && order.userId && order.userId === user.id) {
    return order;
  }

  const providedKey = String(req.headers['x-order-key'] || '').trim();
  if (providedKey && providedKey.length >= 16) {
    const providedHash = sha256Hex(providedKey);
    if (safeEqualString(providedHash, order.accessKeyHash)) {
      return order;
    }
    sendJson(res, 403, { error: 'Invalid order access key.' });
    return null;
  }

  if (user && order.userId && order.userId !== user.id) {
    sendJson(res, 403, { error: 'You do not have access to this order.' });
    return null;
  }

  sendJson(res, 401, { error: 'Please sign in to access this order.' });
  return null;
}

function requireAdmin(req, res) {
  if (!config.adminEnabled) {
    sendJson(res, 503, {
      error: 'Admin login is disabled. Set ADMIN_PASSWORD (8+ chars) in your .env or host Environment tab.',
    });
    return false;
  }

  // 1. Check 30-day HttpOnly admin session cookie (preferred)
  const session = getAuthenticatedAdminSession(req);
  if (session) {
    if (req.method !== 'GET' && req.method !== 'HEAD' && !requireSafeCsrf(req, res)) {
      return false;
    }
    return true;
  }

  // 2. Optional legacy header fallback (if ADMIN_API_KEY is configured)
  const providedKey = String(req.headers['x-admin-key'] || '').trim();
  if (providedKey) {
    const ip = getClientIp(req);
    const blockedFor = checkAdminFailuresBlocked(ip);
    if (blockedFor !== null) {
      sendJson(
        res,
        429,
        { error: 'Too many failed admin authentication attempts. Try again later.' },
        { 'Retry-After': String(blockedFor) }
      );
      return false;
    }
    if (config.adminKeyConfigured && safeEqualString(providedKey, config.adminApiKey)) {
      clearAdminFailures(ip);
      return true;
    }
    recordAdminFailure(ip);
    sendJson(res, 401, { error: 'Invalid admin credentials.' });
    return false;
  }

  sendJson(res, 401, { error: 'Admin sign-in required.' });
  return false;
}

function buildOrderStatusPayload(order) {
  const payload = { order: sanitizeOrderForBuyer(order) };
  if (order.paymentMode === 'manual_upi') {
    payload.upiUri = buildUpiUri({
      upiId: config.upiId,
      merchantName: config.merchantName,
      amountInr: order.amountPaise / 100,
      orderId: order.id,
    });
  } else if (order.paymentMode === 'razorpay' && order.gatewayOrderId) {
    payload.razorpay = {
      keyId: config.razorpayKeyId,
      gatewayOrderId: order.gatewayOrderId,
      amountPaise: order.amountPaise,
      currency: order.currency,
      merchantName: config.merchantName,
      productName: order.productName,
    };
  }
  if (order.status === 'paid') {
    payload.access = createAccessGrant(order.id);
  }
  return payload;
}

async function handleGetConfig(req, res) {
  const [customQr, customContent, protectedDoc, pdfJsReady] = await Promise.all([
    findCustomQrFile(),
    hasCustomContentFile(),
    hasProtectedDocFile(),
    hasPdfJsInstalled(),
  ]);
  sendJson(res, 200, {
    paymentMode: config.paymentMode,
    razorpayConfigured: config.razorpayConfigured,
    upiId: config.upiId,
    merchantName: config.merchantName,
    productName: config.productName,
    productDescription: config.productDescription,
    priceInr: config.priceInr,
    pricePaise: config.pricePaise,
    currency: config.currency,
    hasCustomQr: Boolean(customQr),
    customQrUrl: customQr ? customQr.publicUrl : null,
    hasDynamicQr: Boolean(QRCode),
    hasCustomContentFile: customContent || protectedDoc,
    hasPdfFile: customContent,
    hasProtectedDoc: protectedDoc,
    hasPdfJs: pdfJsReady,
    contentDownloadName: config.contentDownloadName,
  });
}

async function handleAuthMe(req, res) {
  const user = await getAuthenticatedUser(req);
  sendJson(res, 200, { user: user ? sanitizeUser(user) : null });
}

async function handleAuthRegister(req, res) {
  if (!requireSafeCsrf(req, res)) return;
  const rl = authRegisterLimiter.consume(getClientIp(req));
  if (!rl.allowed) return sendRateLimited(res, rl.retryAfterSeconds);

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message });
  }

  const name = sanitizeShortText(body.name, 80);
  const email = sanitizeShortText(body.email, 254).toLowerCase();
  const password = String(body.password || '');

  if (name.length < 2) {
    return sendJson(res, 400, { error: 'Please enter your full name (at least 2 characters).' });
  }
  if (!isValidEmail(email)) {
    return sendJson(res, 400, { error: 'Please enter a valid email address.' });
  }
  if (password.length < 8 || password.length > 128) {
    return sendJson(res, 400, { error: 'Password must be between 8 and 128 characters.' });
  }

  const passwordHash = await hashPassword(password);
  let user;
  try {
    user = await store.createUser({
      id: generateUserId(),
      name,
      email,
      passwordHash,
      sessionVersion: 1,
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    if (err.code === 'EMAIL_EXISTS') {
      return sendJson(res, 409, { error: 'An account with this email already exists. Please sign in.' });
    }
    throw err;
  }

  const token = signSessionToken({
    domain: 'user_session',
    payload: { role: 'user', uid: user.id, ver: user.sessionVersion },
    secret: config.tokenSecret,
    ttlSeconds: config.userCookieTtlSeconds,
  });

  sendJson(
    res,
    201,
    { user: sanitizeUser(user) },
    {
      'Set-Cookie': buildSetCookie({
        name: USER_COOKIE_NAME,
        value: token,
        maxAgeSeconds: config.userCookieTtlSeconds,
        sameSite: 'Lax',
        secure: config.isProduction,
      }),
    }
  );
}

async function handleAuthLogin(req, res) {
  if (!requireSafeCsrf(req, res)) return;
  const ip = getClientIp(req);
  const rl = authLoginLimiter.consume(ip);
  if (!rl.allowed) return sendRateLimited(res, rl.retryAfterSeconds);

  const blockedFor = checkUserFailuresBlocked(ip);
  if (blockedFor !== null) {
    return sendJson(
      res,
      429,
      { error: 'Too many failed sign-in attempts. Please wait a few minutes.' },
      { 'Retry-After': String(blockedFor) }
    );
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message });
  }

  const email = sanitizeShortText(body.email, 254).toLowerCase();
  const password = String(body.password || '');
  if (!email || !password) {
    return sendJson(res, 400, { error: 'Please enter both email and password.' });
  }

  const user = await store.getUserByEmail(email);
  const validPassword = user
    ? await verifyPassword(password, user.passwordHash)
    : await verifyPassword(password, dummyPasswordHash);

  if (!user || !validPassword) {
    recordUserFailure(ip);
    return sendJson(res, 401, { error: 'Invalid email or password.' });
  }

  clearUserFailures(ip);
  const token = signSessionToken({
    domain: 'user_session',
    payload: { role: 'user', uid: user.id, ver: user.sessionVersion || 1 },
    secret: config.tokenSecret,
    ttlSeconds: config.userCookieTtlSeconds,
  });

  sendJson(
    res,
    200,
    { user: sanitizeUser(user) },
    {
      'Set-Cookie': buildSetCookie({
        name: USER_COOKIE_NAME,
        value: token,
        maxAgeSeconds: config.userCookieTtlSeconds,
        sameSite: 'Lax',
        secure: config.isProduction,
      }),
    }
  );
}

async function handleAuthLogout(req, res) {
  if (!requireSafeCsrf(req, res)) return;
  sendJson(
    res,
    200,
    { ok: true },
    {
      'Set-Cookie': buildClearCookie({
        name: USER_COOKIE_NAME,
        sameSite: 'Lax',
        secure: config.isProduction,
      }),
    }
  );
}

async function handleMyOrders(req, res) {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return sendJson(res, 401, { error: 'Please sign in to view your orders.' });
  }
  const orders = await store.listOrdersByUserId(user.id);
  sendJson(res, 200, {
    orders: orders.map((order) => buildOrderStatusPayload(order)),
  });
}

async function handleAdminSession(req, res) {
  const session = getAuthenticatedAdminSession(req);
  sendJson(res, 200, {
    authenticated: Boolean(session),
    configured: config.adminEnabled,
    requiresEmail: config.adminRequiresEmail,
    usesPassword: config.adminPasswordConfigured,
    usesApiKeyFallback: !config.adminPasswordConfigured && config.adminKeyConfigured,
    email: session ? session.sub : undefined,
  });
}

async function handleAdminLogin(req, res) {
  if (!requireSafeCsrf(req, res)) return;
  if (!config.adminEnabled) {
    return sendJson(res, 503, {
      error: 'Admin login is disabled. Set ADMIN_PASSWORD (8+ chars) in your .env or host Environment tab.',
    });
  }

  const ip = getClientIp(req);
  const blockedFor = checkAdminFailuresBlocked(ip);
  if (blockedFor !== null) {
    return sendJson(
      res,
      429,
      { error: 'Too many failed admin login attempts. Try again later.' },
      { 'Retry-After': String(blockedFor) }
    );
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message });
  }

  const email = sanitizeShortText(body.email, 254).toLowerCase();
  const password = String(body.password || '');
  const rememberMe = body.rememberMe !== false;

  if (!password) {
    return sendJson(res, 400, { error: 'Please enter your admin password.' });
  }

  let emailOk = true;
  if (config.adminRequiresEmail) {
    emailOk = Boolean(email) && safeEqualString(email, config.adminEmail);
  }

  let passwordOk = false;
  if (config.adminPasswordHash.startsWith('scrypt$')) {
    passwordOk = await verifyPassword(password, config.adminPasswordHash);
  } else if (config.adminPassword.length >= 8) {
    passwordOk = safeEqualString(password, config.adminPassword);
  } else if (config.adminKeyConfigured) {
    passwordOk = safeEqualString(password, config.adminApiKey);
  }

  if (!emailOk || !passwordOk) {
    recordAdminFailure(ip);
    return sendJson(res, 401, { error: 'Invalid admin credentials.' });
  }

  clearAdminFailures(ip);
  const ttlSeconds = rememberMe ? config.adminCookieTtlSeconds : 12 * 60 * 60;
  const token = signSessionToken({
    domain: 'admin_session',
    payload: {
      role: 'admin',
      sub: config.adminEmail || 'admin',
      ver: config.adminSessionFingerprint,
    },
    secret: config.tokenSecret,
    ttlSeconds,
  });

  sendJson(
    res,
    200,
    {
      authenticated: true,
      email: config.adminEmail || 'admin',
      rememberedDays: rememberMe ? Math.round(ttlSeconds / 86400) : 0,
    },
    {
      'Set-Cookie': buildSetCookie({
        name: ADMIN_COOKIE_NAME,
        value: token,
        maxAgeSeconds: rememberMe ? ttlSeconds : undefined,
        sameSite: 'Strict',
        secure: config.isProduction,
      }),
    }
  );
}

async function handleAdminLogout(req, res) {
  if (!requireSafeCsrf(req, res)) return;
  sendJson(
    res,
    200,
    { ok: true },
    {
      'Set-Cookie': buildClearCookie({
        name: ADMIN_COOKIE_NAME,
        sameSite: 'Strict',
        secure: config.isProduction,
      }),
    }
  );
}

async function handleCreateOrder(req, res) {
  if (!requireSafeCsrf(req, res)) return;
  const ip = getClientIp(req);
  const rl = orderCreateLimiter.consume(ip);
  if (!rl.allowed) return sendRateLimited(res, rl.retryAfterSeconds);

  const user = await getAuthenticatedUser(req);
  if (!user) {
    return sendJson(res, 401, {
      error: 'Please sign in or create an account before creating an order.',
    });
  }

  try {
    await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message });
  }

  const buyerName = user.name;
  const emailRaw = user.email;

  if (config.paymentMode === 'razorpay' && !config.razorpayConfigured) {
    return sendJson(res, 503, {
      error: 'Razorpay mode is enabled, but RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET are not set in .env.',
    });
  }

  const orderId = generateOrderId();
  const orderAccessKey = generateOrderAccessKey();
  const nowIso = new Date().toISOString();

  let gatewayOrderId = '';
  if (config.paymentMode === 'razorpay') {
    try {
      const rzOrder = await createRazorpayOrder({
        keyId: config.razorpayKeyId,
        keySecret: config.razorpayKeySecret,
        amountPaise: config.pricePaise,
        currency: config.currency,
        receipt: orderId,
        notes: {
          orderId,
          product: config.productName.slice(0, 60),
        },
      });
      gatewayOrderId = rzOrder.id;
    } catch (err) {
      console.error('[razorpay] Failed to create order:', err.message);
      return sendJson(res, 502, {
        error: 'Unable to initialize payment gateway order. Please try again.',
      });
    }
  }

  const order = {
    id: orderId,
    userId: user.id,
    accessKeyHash: sha256Hex(orderAccessKey),
    status: 'created',
    paymentMode: config.paymentMode,
    productName: config.productName,
    amountPaise: config.pricePaise,
    currency: config.currency,
    buyerName,
    email: emailRaw,
    submittedUtr: '',
    gatewayOrderId,
    paymentRef: '',
    rejectionReason: '',
    adminNote: '',
    verifiedBy: '',
    createdAt: nowIso,
    utrSubmittedAt: null,
    verifiedAt: null,
    history: [{ at: nowIso, event: 'order_created', mode: config.paymentMode }],
  };

  await store.createOrder(order);

  const payload = buildOrderStatusPayload(order);
  payload.orderAccessKey = orderAccessKey;
  sendJson(res, 201, payload);
}

async function handleGetOrderStatus(req, res, orderId) {
  const rl = statusLimiter.consume(getClientIp(req));
  if (!rl.allowed) return sendRateLimited(res, rl.retryAfterSeconds);

  const order = await requireOrderAccess(req, res, orderId);
  if (!order) return;

  sendJson(res, 200, buildOrderStatusPayload(order));
}

async function handleGetOrderQrSvg(req, res, orderId) {
  const rl = qrLimiter.consume(getClientIp(req));
  if (!rl.allowed) return sendRateLimited(res, rl.retryAfterSeconds);

  if (!QRCode) {
    return sendJson(res, 404, { error: 'Dynamic QR generator package (qrcode) is not installed.' });
  }
  if (!ORDER_ID_REGEX.test(orderId)) {
    return sendJson(res, 400, { error: 'Invalid order ID format.' });
  }
  const order = await store.getOrder(orderId);
  if (!order || order.paymentMode !== 'manual_upi') {
    return sendJson(res, 404, { error: 'Order not found.' });
  }

  const upiUri = buildUpiUri({
    upiId: config.upiId,
    merchantName: config.merchantName,
    amountInr: order.amountPaise / 100,
    orderId: order.id,
  });

  try {
    const svg = await QRCode.toString(upiUri, {
      type: 'svg',
      width: 280,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    });
    setSecurityHeaders(res);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(svg);
  } catch (err) {
    console.error('[qr] Failed to generate QR SVG:', err.message);
    sendJson(res, 500, { error: 'Unable to generate QR code.' });
  }
}

async function handleSubmitUtr(req, res, orderId) {
  if (!requireSafeCsrf(req, res)) return;
  const rl = utrSubmitLimiter.consume(getClientIp(req));
  if (!rl.allowed) return sendRateLimited(res, rl.retryAfterSeconds);

  const existing = await requireOrderAccess(req, res, orderId);
  if (!existing) return;

  if (existing.paymentMode !== 'manual_upi') {
    return sendJson(res, 400, { error: 'Manual UTR submission is not enabled for this order.' });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message });
  }

  const normalizedUtr = String(body.utr || '').replace(/\s+/g, '');
  if (!isValidUtr(normalizedUtr)) {
    return sendJson(res, 400, {
      error: 'Please enter a valid 12-digit numeric UPI Reference / UTR number.',
    });
  }

  const buyerName = existing.userId
    ? existing.buyerName
    : body.buyerName !== undefined
      ? sanitizeShortText(body.buyerName, 80)
      : existing.buyerName;
  const emailRaw = existing.userId
    ? existing.email
    : body.email !== undefined
      ? sanitizeShortText(body.email, 254).toLowerCase()
      : existing.email;
  if (emailRaw && !isValidEmail(emailRaw)) {
    return sendJson(res, 400, { error: 'Please enter a valid email address.' });
  }

  const outcome = await store.mutate((state) => {
    const order = state.orders[orderId];
    if (!order) {
      return { dirty: false, value: { status: 404, error: 'Order not found.' } };
    }
    if (order.status === 'paid') {
      return { dirty: false, value: { status: 200, order: structuredClone(order) } };
    }
    if (order.status === 'pending_verification') {
      return {
        dirty: false,
        value: {
          status: 409,
          error: 'A UTR has already been submitted for this order and is awaiting verification.',
        },
      };
    }

    const existingUtrUse = state.usedUtrs[normalizedUtr];
    if (existingUtrUse && existingUtrUse.orderId !== orderId) {
      return {
        dirty: false,
        value: {
          status: 409,
          error: 'This UTR number has already been used for another order.',
        },
      };
    }

    const nowIso = new Date().toISOString();
    order.submittedUtr = normalizedUtr;
    order.buyerName = buyerName;
    order.email = emailRaw;
    order.rejectionReason = '';
    order.status = 'pending_verification';
    order.utrSubmittedAt = nowIso;
    order.history = Array.isArray(order.history) ? order.history : [];
    order.history.push({ at: nowIso, event: 'utr_submitted', utr: normalizedUtr });

    state.usedUtrs[normalizedUtr] = {
      orderId,
      status: 'pending',
      reservedAt: nowIso,
    };

    return { dirty: true, value: { status: 200, order: structuredClone(order) } };
  });

  if (outcome.error) {
    return sendJson(res, outcome.status, { error: outcome.error });
  }

  sendJson(res, outcome.status, buildOrderStatusPayload(outcome.order));
}

async function handleGatewayVerify(req, res) {
  if (!requireSafeCsrf(req, res)) return;
  const rl = gatewayVerifyLimiter.consume(getClientIp(req));
  if (!rl.allowed) return sendRateLimited(res, rl.retryAfterSeconds);

  if (config.paymentMode !== 'razorpay' || !config.razorpayConfigured) {
    return sendJson(res, 503, { error: 'Razorpay verification is not enabled on this server.' });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message });
  }

  const orderId = String(body.orderId || '').trim();
  const gatewayOrderId = String(body.razorpay_order_id || '').trim();
  const paymentId = String(body.razorpay_payment_id || '').trim();
  const signature = String(body.razorpay_signature || '').trim();

  const order = await requireOrderAccess(req, res, orderId);
  if (!order) return;

  if (order.paymentMode !== 'razorpay' || !order.gatewayOrderId) {
    return sendJson(res, 400, { error: 'Order was not created for Razorpay checkout.' });
  }
  if (!gatewayOrderId || !paymentId || !signature) {
    return sendJson(res, 400, { error: 'Missing required payment verification fields.' });
  }
  if (!safeEqualString(gatewayOrderId, order.gatewayOrderId)) {
    return sendJson(res, 400, { error: 'Payment order ID mismatch.' });
  }

  const signatureValid = verifyPaymentSignature({
    gatewayOrderId: order.gatewayOrderId,
    paymentId,
    signature,
    keySecret: config.razorpayKeySecret,
  });
  if (!signatureValid) {
    return sendJson(res, 400, { error: 'Invalid payment signature. Verification failed.' });
  }

  // Defense-in-depth: independently confirm status, amount, currency & order_id with Razorpay API
  let payment;
  try {
    payment = await fetchRazorpayPayment({
      keyId: config.razorpayKeyId,
      keySecret: config.razorpayKeySecret,
      paymentId,
    });
  } catch (err) {
    console.error('[razorpay] Failed to fetch payment for verification:', err.message);
    return sendJson(res, 502, {
      error: 'Signature verified, but gateway status lookup failed. Please retry in a moment.',
    });
  }

  const validStatus = payment.status === 'captured' || payment.status === 'authorized';
  if (
    !validStatus ||
    payment.order_id !== order.gatewayOrderId ||
    Number(payment.amount) !== order.amountPaise ||
    String(payment.currency || '').toUpperCase() !== order.currency
  ) {
    return sendJson(res, 400, {
      error: 'Payment status, amount, or order details did not match server expectations.',
    });
  }

  const outcome = await store.mutate((state) => {
    const current = state.orders[orderId];
    if (!current) {
      return { dirty: false, value: { status: 404, error: 'Order not found.' } };
    }
    const existingOwner = state.usedGatewayPayments[paymentId];
    if (existingOwner && existingOwner !== orderId) {
      return { dirty: false, value: { status: 409, error: 'Payment ID already linked to another order.' } };
    }
    if (current.status === 'paid') {
      return { dirty: false, value: { status: 200, order: structuredClone(current) } };
    }

    const nowIso = new Date().toISOString();
    current.status = 'paid';
    current.paymentRef = paymentId;
    current.verifiedAt = nowIso;
    current.verifiedBy = 'razorpay_api';
    current.history = Array.isArray(current.history) ? current.history : [];
    current.history.push({ at: nowIso, event: 'payment_verified', by: 'razorpay_api', paymentId });

    state.usedGatewayPayments[paymentId] = orderId;
    return { dirty: true, value: { status: 200, order: structuredClone(current) } };
  });

  if (outcome.error) {
    return sendJson(res, outcome.status, { error: outcome.error });
  }

  sendJson(res, outcome.status, buildOrderStatusPayload(outcome.order));
}

async function handleRazorpayWebhook(req, res) {
  if (!config.razorpayWebhookSecret) {
    return sendJson(res, 503, { error: 'RAZORPAY_WEBHOOK_SECRET is not configured.' });
  }

  let rawBody;
  try {
    rawBody = await readRawBody(req, 65536);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message });
  }

  const signature = String(req.headers['x-razorpay-signature'] || '').trim();
  if (
    !verifyWebhookSignature({
      rawBodyBuffer: rawBody,
      signature,
      webhookSecret: config.razorpayWebhookSecret,
    })
  ) {
    return sendJson(res, 401, { error: 'Invalid webhook signature.' });
  }

  let event;
  try {
    event = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return sendJson(res, 400, { error: 'Invalid webhook JSON.' });
  }

  const eventName = String(event && event.event ? event.event : '');
  if (eventName !== 'payment.captured' && eventName !== 'order.paid') {
    return sendJson(res, 200, { received: true, ignored: true });
  }

  const paymentEntity =
    event.payload && event.payload.payment && event.payload.payment.entity
      ? event.payload.payment.entity
      : null;

  if (!paymentEntity || !paymentEntity.order_id || !paymentEntity.id) {
    return sendJson(res, 200, { received: true, ignored: true });
  }

  const gatewayOrderId = String(paymentEntity.order_id);
  const paymentId = String(paymentEntity.id);
  const amountPaise = Number(paymentEntity.amount);
  const currency = String(paymentEntity.currency || '').toUpperCase();

  const matchingOrder = await store.findOrderByGatewayOrderId(gatewayOrderId);
  if (!matchingOrder) {
    return sendJson(res, 200, { received: true, ignored: true });
  }

  if (amountPaise !== matchingOrder.amountPaise || currency !== matchingOrder.currency) {
    console.warn('[webhook] Amount/currency mismatch for order', matchingOrder.id);
    return sendJson(res, 400, { error: 'Webhook amount or currency mismatch.' });
  }

  await store.mutate((state) => {
    const order = state.orders[matchingOrder.id];
    if (!order || order.status === 'paid') return { dirty: false };
    const existingOwner = state.usedGatewayPayments[paymentId];
    if (existingOwner && existingOwner !== order.id) return { dirty: false };

    const nowIso = new Date().toISOString();
    order.status = 'paid';
    order.paymentRef = paymentId;
    order.verifiedAt = nowIso;
    order.verifiedBy = 'razorpay_webhook';
    order.history = Array.isArray(order.history) ? order.history : [];
    order.history.push({ at: nowIso, event: eventName, by: 'razorpay_webhook', paymentId });

    state.usedGatewayPayments[paymentId] = order.id;
    return { dirty: true };
  });

  sendJson(res, 200, { received: true });
}

async function requirePaidContentToken(req, res, urlObj, { allowQueryToken = false } = {}) {
  let token = '';
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    token = authHeader.slice(7).trim();
  } else if (allowQueryToken && urlObj) {
    token = String(urlObj.searchParams.get('token') || '').trim();
  }

  const verified = verifyAccessToken(token, config.tokenSecret);
  if (!verified) {
    sendJson(res, 401, {
      error: 'Access token is missing, invalid, or expired. Refresh your view session.',
    });
    return null;
  }

  const order = await store.getOrder(verified.orderId);
  if (!order || order.status !== 'paid') {
    sendJson(res, 403, { error: 'Payment has not been verified and approved by admin for this order.' });
    return null;
  }

  return order;
}

async function handleGetContentInfo(req, res) {
  const order = await requirePaidContentToken(req, res, null, { allowQueryToken: false });
  if (!order) return;

  const [hasPdf, hasDoc, pdfJsReady] = await Promise.all([
    hasCustomContentFile(),
    hasProtectedDocFile(),
    hasPdfJsInstalled(),
  ]);

  let mode = 'sample_pdf';
  if (hasPdf && pdfJsReady) mode = 'pdf_canvas';
  else if (hasPdf) mode = 'pdf_inline';
  else if (hasDoc) mode = 'doc_canvas';

  const watermarkText = `${order.id}  |  ${order.paymentRef || order.submittedUtr || 'VERIFIED'}  |  DO NOT DOWNLOAD OR RECORD`;
  sendJson(res, 200, {
    mode,
    watermarkText,
    orderId: order.id,
    paymentRef: order.paymentRef || order.submittedUtr || 'VERIFIED',
    verifiedAt: order.verifiedAt,
    documentUrl: '/api/content/document',
    pdfStreamUrl: '/api/content',
    pdfJsUrl: pdfJsReady ? '/vendor/pdfjs/pdf.min.mjs' : null,
    pdfWorkerUrl: pdfJsReady ? '/vendor/pdfjs/pdf.worker.min.mjs' : null,
    hasPdfFile: hasPdf,
    hasPdfJs: pdfJsReady,
  });
}

async function handleGetContentDocument(req, res) {
  const order = await requirePaidContentToken(req, res, null, { allowQueryToken: false });
  if (!order) return;

  try {
    const raw = await fsp.readFile(config.protectedDocPath, 'utf8');
    const doc = JSON.parse(raw);
    setSecurityHeaders(res, { isContent: true });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, private');
    res.setHeader('Pragma', 'no-cache');
    res.end(
      JSON.stringify({
        document: doc,
        watermark: {
          orderId: order.id,
          paymentRef: order.paymentRef || order.submittedUtr || 'VERIFIED',
          verifiedAt: order.verifiedAt || new Date().toISOString(),
        },
      })
    );
  } catch (err) {
    if (err.code === 'ENOENT') {
      return sendJson(res, 404, { error: 'Protected document is not configured yet.' });
    }
    console.error('[content] Protected doc error:', err.message);
    sendJson(res, 500, { error: 'Unable to load protected document.' });
  }
}

async function handleGetContent(req, res, urlObj) {
  const order = await requirePaidContentToken(req, res, urlObj, { allowQueryToken: true });
  if (!order) return;

  // View-only: NEVER send Content-Disposition: attachment
  const safeName = config.contentDownloadName.replace(/"/g, '');
  const disposition = `inline; filename="${safeName}"`;

  setSecurityHeaders(res, { isContent: true });
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Content-Disposition', disposition);

  let customStat = null;
  try {
    const stat = await fsp.stat(config.contentFilePath);
    if (stat.isFile()) customStat = stat;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('[content] Stat error:', err.message);
      return sendJson(res, 500, { error: 'Failed to access protected content.' });
    }
  }

  if (customStat) {
    try {
      const realExt = path.extname(config.contentFilePath).toLowerCase();
      res.statusCode = 200;
      res.setHeader('Content-Type', MIME_TYPES[realExt] || 'application/pdf');
      res.setHeader('Content-Length', customStat.size);

      const stream = fs.createReadStream(config.contentFilePath);
      stream.on('error', (err) => {
        console.error('[content] Stream error:', err.message);
        if (!res.headersSent) {
          sendJson(res, 500, { error: 'Failed to read protected content.' });
        } else {
          res.destroy();
        }
      });
      stream.pipe(res);
      return;
    } catch (err) {
      console.error('[content] Read error:', err.message);
      return sendJson(res, 500, { error: 'Failed to access protected content.' });
    }
  }

  const pdfBuffer = buildSamplePdf({
    orderId: order.id,
    productName: order.productName,
    merchantName: config.merchantName,
    verifiedAt: order.verifiedAt,
    paymentRef: order.paymentRef || order.submittedUtr || 'Verified',
  });
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Length', pdfBuffer.length);
  res.end(pdfBuffer);
}

async function handleServePdfJsAsset(req, res, pathname) {
  const filePath = PDFJS_FILES[pathname];
  if (!filePath) return sendJson(res, 404, { error: 'Not found' });
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) return sendJson(res, 404, { error: 'Not found' });
    setSecurityHeaders(res);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    res.setHeader('Content-Length', stat.size);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) sendJson(res, 500, { error: 'Failed to load viewer library.' });
      else res.destroy();
    });
    stream.pipe(res);
  } catch {
    sendJson(res, 404, { error: 'Optional pdfjs-dist viewer library is not installed.' });
  }
}

async function handleAdminListOrders(req, res) {
  if (!requireAdmin(req, res)) return;
  const orders = await store.listOrders();
  let pendingCount = 0;
  let paidCount = 0;
  let rejectedCount = 0;
  let revenuePaise = 0;

  for (const order of orders) {
    if (order.status === 'pending_verification') pendingCount += 1;
    else if (order.status === 'paid') {
      paidCount += 1;
      revenuePaise += Number(order.amountPaise || 0);
    } else if (order.status === 'rejected') rejectedCount += 1;
  }

  sendJson(res, 200, {
    stats: {
      totalOrders: orders.length,
      pendingCount,
      paidCount,
      rejectedCount,
      revenueInr: revenuePaise / 100,
    },
    orders: orders.map(sanitizeOrderForAdmin),
  });
}

async function handleAdminApprove(req, res, orderId) {
  if (!requireAdmin(req, res)) return;
  if (!ORDER_ID_REGEX.test(orderId)) {
    return sendJson(res, 400, { error: 'Invalid order ID format.' });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message });
  }

  const note = sanitizeShortText(body.note, 200);
  const overrideUtr = body.utr ? String(body.utr).replace(/\s+/g, '') : '';
  if (overrideUtr && !isValidUtr(overrideUtr)) {
    return sendJson(res, 400, { error: 'If provided, UTR must be exactly 12 digits.' });
  }

  const outcome = await store.mutate((state) => {
    const order = state.orders[orderId];
    if (!order) return { dirty: false, value: { status: 404, error: 'Order not found.' } };
    if (order.status === 'paid') {
      return { dirty: false, value: { status: 200, order: structuredClone(order) } };
    }

    const finalUtr = overrideUtr || order.submittedUtr;
    if (order.paymentMode === 'manual_upi' && finalUtr) {
      const existingUse = state.usedUtrs[finalUtr];
      if (existingUse && existingUse.orderId !== orderId) {
        return {
          dirty: false,
          value: { status: 409, error: 'This UTR is already assigned to a different order.' },
        };
      }
      state.usedUtrs[finalUtr] = {
        orderId,
        status: 'paid',
        verifiedAt: new Date().toISOString(),
      };
      order.submittedUtr = finalUtr;
    }

    const nowIso = new Date().toISOString();
    order.status = 'paid';
    order.paymentRef = finalUtr || order.paymentRef || `ADMIN-${nowIso.slice(0, 10)}`;
    order.rejectionReason = '';
    order.adminNote = note;
    order.verifiedAt = nowIso;
    order.verifiedBy = 'admin';
    order.history = Array.isArray(order.history) ? order.history : [];
    order.history.push({ at: nowIso, event: 'approved', by: 'admin', note, utr: finalUtr });

    return { dirty: true, value: { status: 200, order: structuredClone(order) } };
  });

  if (outcome.error) return sendJson(res, outcome.status, { error: outcome.error });
  sendJson(res, outcome.status, { order: sanitizeOrderForAdmin(outcome.order) });
}

async function handleAdminReject(req, res, orderId) {
  if (!requireAdmin(req, res)) return;
  if (!ORDER_ID_REGEX.test(orderId)) {
    return sendJson(res, 400, { error: 'Invalid order ID format.' });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, { error: err.message });
  }

  const reason = sanitizeShortText(
    body.reason || 'We could not match this UTR with a received payment. Please verify and resubmit.',
    240
  );

  const outcome = await store.mutate((state) => {
    const order = state.orders[orderId];
    if (!order) return { dirty: false, value: { status: 404, error: 'Order not found.' } };
    if (order.status === 'paid') {
      return { dirty: false, value: { status: 409, error: 'Paid orders cannot be rejected.' } };
    }

    const previousUtr = order.submittedUtr;
    if (previousUtr && state.usedUtrs[previousUtr] && state.usedUtrs[previousUtr].orderId === orderId) {
      delete state.usedUtrs[previousUtr];
    }

    const nowIso = new Date().toISOString();
    order.status = 'rejected';
    order.rejectionReason = reason;
    order.history = Array.isArray(order.history) ? order.history : [];
    order.history.push({ at: nowIso, event: 'rejected', by: 'admin', previousUtr, reason });

    return { dirty: true, value: { status: 200, order: structuredClone(order) } };
  });

  if (outcome.error) return sendJson(res, outcome.status, { error: outcome.error });
  sendJson(res, outcome.status, { order: sanitizeOrderForAdmin(outcome.order) });
}

async function serveStaticFile(req, res, pathname) {
  let targetPath;
  if (pathname === '/') {
    targetPath = path.join(config.publicDir, 'index.html');
  } else if (pathname === '/admin' || pathname === '/admin/') {
    targetPath = path.join(config.publicDir, 'admin.html');
  } else {
    targetPath = resolveSafeStaticPath(config.publicDir, pathname);
  }

  if (!targetPath) {
    return sendJson(res, 403, { error: 'Forbidden' });
  }

  const ext = path.extname(targetPath).toLowerCase();
  const contentType = MIME_TYPES[ext];
  if (!contentType) {
    return sendJson(res, 404, { error: 'Not found' });
  }

  let realPublic;
  let realTarget;
  try {
    const stat = await fsp.stat(targetPath);
    if (!stat.isFile()) return sendJson(res, 404, { error: 'Not found' });
    [realPublic, realTarget] = await Promise.all([
      fsp.realpath(config.publicDir),
      fsp.realpath(targetPath),
    ]);
    if (!realTarget.startsWith(realPublic + path.sep)) {
      return sendJson(res, 403, { error: 'Forbidden' });
    }

    setSecurityHeaders(res);
    res.statusCode = 200;
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Length', stat.size);
    res.setHeader('Cache-Control', ext === '.html' ? 'no-cache' : 'public, max-age=300');

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(realTarget);
    stream.on('error', () => {
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal server error' });
      else res.destroy();
    });
    stream.pipe(res);
  } catch (err) {
    if (err.code === 'ENOENT') {
      return sendJson(res, 404, { error: 'Not found' });
    }
    console.error('[static] Error:', err.message);
    sendJson(res, 500, { error: 'Internal server error' });
  }
}

async function handleRequest(req, res) {
  let urlObj;
  try {
    urlObj = new URL(req.url || '/', 'http://localhost');
  } catch {
    return sendJson(res, 400, { error: 'Malformed request URL' });
  }

  const method = (req.method || 'GET').toUpperCase();
  const pathname = urlObj.pathname;

  try {
    if (pathname === '/healthz' && (method === 'GET' || method === 'HEAD')) {
      setSecurityHeaders(res);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      if (method === 'HEAD') return res.end();
      return res.end(JSON.stringify({ ok: true }));
    }
    if (pathname === '/api/config' && method === 'GET') {
      return await handleGetConfig(req, res);
    }
    if (pathname === '/api/auth/me' && method === 'GET') {
      return await handleAuthMe(req, res);
    }
    if (pathname === '/api/auth/register' && method === 'POST') {
      return await handleAuthRegister(req, res);
    }
    if (pathname === '/api/auth/login' && method === 'POST') {
      return await handleAuthLogin(req, res);
    }
    if (pathname === '/api/auth/logout' && method === 'POST') {
      return await handleAuthLogout(req, res);
    }
    if (pathname === '/api/my/orders' && method === 'GET') {
      return await handleMyOrders(req, res);
    }
    if (pathname === '/api/orders' && method === 'POST') {
      return await handleCreateOrder(req, res);
    }

    const statusMatch = pathname.match(/^\/api\/orders\/([^/]+)\/status$/);
    if (statusMatch && method === 'GET') {
      return await handleGetOrderStatus(req, res, statusMatch[1]);
    }

    const qrMatch = pathname.match(/^\/api\/orders\/([^/]+)\/qr\.svg$/);
    if (qrMatch && method === 'GET') {
      return await handleGetOrderQrSvg(req, res, qrMatch[1]);
    }

    const utrMatch = pathname.match(/^\/api\/orders\/([^/]+)\/submit-utr$/);
    if (utrMatch && method === 'POST') {
      return await handleSubmitUtr(req, res, utrMatch[1]);
    }

    if (pathname === '/api/gateway/verify' && method === 'POST') {
      return await handleGatewayVerify(req, res);
    }
    if (pathname === '/api/webhooks/razorpay' && method === 'POST') {
      return await handleRazorpayWebhook(req, res);
    }
    if (pathname === '/api/content/info' && method === 'GET') {
      return await handleGetContentInfo(req, res);
    }
    if (pathname === '/api/content/document' && method === 'GET') {
      return await handleGetContentDocument(req, res);
    }
    if (pathname === '/api/content' && method === 'GET') {
      return await handleGetContent(req, res, urlObj);
    }
    if (Object.prototype.hasOwnProperty.call(PDFJS_FILES, pathname) && (method === 'GET' || method === 'HEAD')) {
      return await handleServePdfJsAsset(req, res, pathname);
    }

    if (pathname === '/api/admin/session' && method === 'GET') {
      return await handleAdminSession(req, res);
    }
    if (pathname === '/api/admin/login' && method === 'POST') {
      return await handleAdminLogin(req, res);
    }
    if (pathname === '/api/admin/logout' && method === 'POST') {
      return await handleAdminLogout(req, res);
    }
    if (pathname === '/api/admin/orders' && method === 'GET') {
      return await handleAdminListOrders(req, res);
    }
    const approveMatch = pathname.match(/^\/api\/admin\/orders\/([^/]+)\/approve$/);
    if (approveMatch && method === 'POST') {
      return await handleAdminApprove(req, res, approveMatch[1]);
    }
    const rejectMatch = pathname.match(/^\/api\/admin\/orders\/([^/]+)\/reject$/);
    if (rejectMatch && method === 'POST') {
      return await handleAdminReject(req, res, rejectMatch[1]);
    }

    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { error: 'API endpoint not found.' });
    }

    if (method === 'GET' || method === 'HEAD') {
      return await serveStaticFile(req, res, pathname);
    }

    sendJson(res, 405, { error: 'Method not allowed.' });
  } catch (err) {
    console.error('[server] Unhandled error:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Internal server error.' });
    } else {
      res.destroy();
    }
  }
}

async function start() {
  await store.init();
  dummyPasswordHash = await hashPassword(crypto.randomBytes(32).toString('hex'));
  await fsp.mkdir(config.privateDir, { recursive: true });
  await fsp.mkdir(path.join(config.publicDir, 'assets'), { recursive: true });

  const server = http.createServer(handleRequest);
  server.headersTimeout = 15000;
  server.requestTimeout = 30000;
  server.keepAliveTimeout = 5000;

  server.listen(config.port, config.host, async () => {
    const [customQr, customContent, protectedDoc, pdfJsReady] = await Promise.all([
      findCustomQrFile(),
      hasCustomContentFile(),
      hasProtectedDocFile(),
      hasPdfJsInstalled(),
    ]);
    console.log('\n============================================================');
    console.log(`  UPI PPD Checkout Server running at http://${config.host}:${config.port}`);
    console.log(`  Admin Console:                   http://${config.host}:${config.port}/admin`);
    console.log('------------------------------------------------------------');
    console.log(`  Payment Mode : ${config.paymentMode}`);
    console.log(`  UPI ID       : ${config.upiId}`);
    console.log(`  Price        : INR ${config.priceInr.toFixed(2)}`);
    console.log(`  Custom QR    : ${customQr ? customQr.publicUrl : 'NOT FOUND (copy image to public/assets/upi-qr.jpg)'}`);
    console.log(`  Dynamic QR   : ${QRCode ? 'enabled (qrcode package)' : 'optional (run: npm install qrcode)'}`);
    console.log(
      `  Viewer Mode  : ${
        customContent && pdfJsReady
          ? 'PDF.js locked canvas (no download toolbar)'
          : protectedDoc
            ? 'Private protected canvas viewer (2-page resume)'
            : customContent
              ? 'inline PDF (run: npm install pdfjs-dist for locked canvas)'
              : 'sample PDF fallback'
      }`
    );
    if (config.tokenSecretEphemeral) {
      console.warn('  [WARN] TOKEN_SECRET not set (or <32 chars). Using ephemeral key for this run.');
    }
    if (!config.adminEnabled) {
      console.warn('  [WARN] Set ADMIN_PASSWORD (8+ chars) in .env to enable /admin login.');
    } else if (config.adminPasswordConfigured) {
      console.log('  Admin Auth   : password + 30-day HttpOnly session cookie');
    } else {
      console.log('  Admin Auth   : ADMIN_API_KEY fallback + 30-day HttpOnly session cookie');
    }
    if (config.paymentMode === 'razorpay' && !config.razorpayConfigured) {
      console.warn('  [WARN] PAYMENT_MODE=razorpay but RAZORPAY_KEY_ID/SECRET are missing.');
    }
    console.log('============================================================\n');
  });

  const shutdown = () => {
    console.log('\nShutting down gracefully...');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
