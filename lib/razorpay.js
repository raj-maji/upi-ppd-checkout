'use strict';

const https = require('node:https');
const { hmacSha256Hex, safeEqualHex } = require('./security');

function razorpayRequest({ method, apiPath, keyId, keySecret, body }) {
  return new Promise((resolve, reject) => {
    const auth = Buffer.from(`${keyId}:${keySecret}`, 'utf8').toString('base64');
    const payload = body ? JSON.stringify(body) : null;
    const headers = {
      Authorization: `Basic ${auth}`,
      Accept: 'application/json',
    };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload, 'utf8');
    }

    const req = https.request(
      {
        hostname: 'api.razorpay.com',
        port: 443,
        path: apiPath,
        method,
        headers,
        timeout: 15000,
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > 1024 * 1024) {
            req.destroy(new Error('Gateway response exceeded size limit'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed = null;
          try {
            parsed = text ? JSON.parse(text) : {};
          } catch {
            return reject(new Error(`Invalid JSON from Razorpay (HTTP ${res.statusCode})`));
          }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            return resolve(parsed);
          }
          const msg =
            (parsed && parsed.error && parsed.error.description) ||
            `Razorpay API error (HTTP ${res.statusCode})`;
          const err = new Error(msg);
          err.statusCode = res.statusCode;
          return reject(err);
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Razorpay API request timed out'));
    });
    req.on('error', reject);

    if (payload) req.write(payload);
    req.end();
  });
}

async function createRazorpayOrder({ keyId, keySecret, amountPaise, currency, receipt, notes }) {
  return razorpayRequest({
    method: 'POST',
    apiPath: '/v1/orders',
    keyId,
    keySecret,
    body: {
      amount: amountPaise,
      currency,
      receipt,
      payment_capture: 1,
      notes: notes || {},
    },
  });
}

async function fetchRazorpayPayment({ keyId, keySecret, paymentId }) {
  if (!/^pay_[A-Za-z0-9]+$/.test(String(paymentId || ''))) {
    throw new Error('Invalid Razorpay payment ID format');
  }
  return razorpayRequest({
    method: 'GET',
    apiPath: `/v1/payments/${encodeURIComponent(paymentId)}`,
    keyId,
    keySecret,
  });
}

function verifyPaymentSignature({ gatewayOrderId, paymentId, signature, keySecret }) {
  if (!gatewayOrderId || !paymentId || !signature || !keySecret) return false;
  const expected = hmacSha256Hex(`${gatewayOrderId}|${paymentId}`, keySecret);
  return safeEqualHex(signature, expected);
}

function verifyWebhookSignature({ rawBodyBuffer, signature, webhookSecret }) {
  if (!Buffer.isBuffer(rawBodyBuffer) || !signature || !webhookSecret) return false;
  const expected = hmacSha256Hex(rawBodyBuffer, webhookSecret);
  return safeEqualHex(signature, expected);
}

module.exports = {
  createRazorpayOrder,
  fetchRazorpayPayment,
  verifyPaymentSignature,
  verifyWebhookSignature,
};
