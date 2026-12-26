'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT_DIR = path.resolve(__dirname, '..');

function loadEnvFile(filePath) {
  let content;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;

    const key = line.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (Object.prototype.hasOwnProperty.call(process.env, key)) continue;

    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

loadEnvFile(path.join(ROOT_DIR, '.env'));

function parsePositiveNumber(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

function parsePort(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) return fallback;
  return parsed;
}

function normalizePaymentMode(value) {
  const normalized = String(value || 'manual_upi').trim().toLowerCase();
  if (normalized === 'razorpay') return 'razorpay';
  return 'manual_upi';
}

function resolveInsideRoot(relativePath, fallbackRelative) {
  const candidate = String(relativePath || fallbackRelative).trim();
  const resolved = path.resolve(ROOT_DIR, candidate);
  if (!resolved.startsWith(ROOT_DIR + path.sep)) {
    return path.resolve(ROOT_DIR, fallbackRelative);
  }
  return resolved;
}

const rawPriceInr = parsePositiveNumber(process.env.PRODUCT_PRICE_INR, 199, 1, 1000000);
const pricePaise = Math.round(rawPriceInr * 100);
const priceInr = pricePaise / 100;

let tokenSecret = String(process.env.TOKEN_SECRET || '').trim();
let tokenSecretEphemeral = false;
if (tokenSecret.length < 32) {
  tokenSecret = crypto.randomBytes(32).toString('hex');
  tokenSecretEphemeral = true;
}

const adminApiKey = String(process.env.ADMIN_API_KEY || '').trim();
const adminEmail = String(process.env.ADMIN_EMAIL || 'majiyuvaraj@gmail.com').trim().toLowerCase();
const adminPassword = String(process.env.ADMIN_PASSWORD || '');
const adminPasswordHash = String(process.env.ADMIN_PASSWORD_HASH || '').trim();
const adminPasswordConfigured = adminPassword.length >= 8 || adminPasswordHash.startsWith('scrypt$');
const adminKeyConfigured = adminApiKey.length >= 16;
const adminEnabled = adminPasswordConfigured || adminKeyConfigured;
const adminRequiresEmail = Boolean(adminEmail);

const adminSessionFingerprint = crypto
  .createHash('sha256')
  .update(`${adminEmail}|${adminPasswordHash || adminPassword}|${adminApiKey}`, 'utf8')
  .digest('hex')
  .slice(0, 20);

const paymentMode = normalizePaymentMode(process.env.PAYMENT_MODE);
const razorpayKeyId = String(process.env.RAZORPAY_KEY_ID || '').trim();
const razorpayKeySecret = String(process.env.RAZORPAY_KEY_SECRET || '').trim();
const razorpayWebhookSecret = String(process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();

const safeDownloadName = String(process.env.CONTENT_DOWNLOAD_NAME || 'PPD-Document.pdf')
  .replace(/[^\w.\- ]+/g, '_')
  .replace(/^\.+/, '') || 'PPD-Document.pdf';

const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(ROOT_DIR, 'data');

const contentFilePath = process.env.CONTENT_FILE_PATH
  ? path.isAbsolute(process.env.CONTENT_FILE_PATH)
    ? path.resolve(process.env.CONTENT_FILE_PATH)
    : resolveInsideRoot(process.env.CONTENT_FILE_PATH, 'private/content.pdf')
  : path.join(ROOT_DIR, 'private', 'content.pdf');

const protectedDocPath = process.env.PROTECTED_DOC_PATH
  ? path.isAbsolute(process.env.PROTECTED_DOC_PATH)
    ? path.resolve(process.env.PROTECTED_DOC_PATH)
    : resolveInsideRoot(process.env.PROTECTED_DOC_PATH, 'private/protected-document.json')
  : path.join(ROOT_DIR, 'private', 'protected-document.json');

const trustProxy = ['1', 'true', 'yes'].includes(
  String(process.env.TRUST_PROXY || '').trim().toLowerCase()
);

const config = Object.freeze({
  rootDir: ROOT_DIR,
  publicDir: path.join(ROOT_DIR, 'public'),
  privateDir: path.join(ROOT_DIR, 'private'),
  dataDir,
  ordersFile: path.join(dataDir, 'orders.json'),
  customQrPaths: [
    path.join(ROOT_DIR, 'public', 'assets', 'upi-qr.jpg'),
    path.join(ROOT_DIR, 'public', 'assets', 'upi-qr.jpeg'),
    path.join(ROOT_DIR, 'public', 'assets', 'upi-qr.png'),
    path.join(ROOT_DIR, 'public', 'assets', 'upi-qr.webp'),
  ],

  nodeEnv: String(process.env.NODE_ENV || 'development').trim().toLowerCase(),
  isProduction: String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production',
  host: String(process.env.HOST || '127.0.0.1').trim() || '127.0.0.1',
  port: parsePort(process.env.PORT, 3000),
  trustProxy,

  paymentMode,
  upiId: String(process.env.UPI_ID || '9875350176-1@nyes').trim(),
  merchantName: String(process.env.MERCHANT_NAME || 'Yuvaraj Maji').trim(),
  productName: String(process.env.PRODUCT_NAME || 'PPD Digital Access (PDF)').trim(),
  productDescription: String(
    process.env.PRODUCT_DESCRIPTION ||
      'Complete digital document with instant preview and PDF download after verified payment.'
  ).trim(),
  priceInr,
  pricePaise,
  currency: 'INR',

  contentFilePath,
  protectedDocPath,
  contentDownloadName: safeDownloadName,

  tokenSecret,
  tokenSecretEphemeral,
  accessTokenTtlSeconds: Math.floor(
    parsePositiveNumber(process.env.ACCESS_TOKEN_TTL_SECONDS, 3600, 60, 86400)
  ),

  adminApiKey,
  adminEmail,
  adminPassword,
  adminPasswordHash,
  adminPasswordConfigured,
  adminKeyConfigured,
  adminRequiresEmail,
  adminSessionFingerprint,
  adminEnabled,
  adminCookieTtlSeconds: Math.floor(
    parsePositiveNumber(process.env.ADMIN_SESSION_TTL_SECONDS, 30 * 24 * 60 * 60, 300, 90 * 24 * 60 * 60)
  ),
  userCookieTtlSeconds: Math.floor(
    parsePositiveNumber(process.env.USER_SESSION_TTL_SECONDS, 7 * 24 * 60 * 60, 300, 30 * 24 * 60 * 60)
  ),

  razorpayKeyId,
  razorpayKeySecret,
  razorpayWebhookSecret,
  razorpayConfigured: Boolean(razorpayKeyId && razorpayKeySecret),
});

module.exports = config;
