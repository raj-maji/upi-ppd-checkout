# UPI PPD Checkout

A secure checkout page (HTML/CSS/JS) with a **zero-dependency Node.js backend** that displays your UPI ID (`9875350176-1@nyes`) and QR code, creates server-authoritative payment orders, verifies transactions, and unlocks protected PDF ("PPD") content using short-lived signed access tokens.

## Two Verification Modes

| Mode (`PAYMENT_MODE`) | How it works | When to use |
| :--- | :--- | :--- |
| `manual_upi` *(default)* | Shows your UPI ID (`9875350176-1@nyes`) and QR screenshot immediately on first visit. Buyers pay and submit their 12-digit UTR number. You confirm the receipt in your bank/Navi app and click **Approve** in `/admin`. The buyer's page automatically polls and unlocks the PDF. | Works immediately with your personal UPI ID (personal UPI IDs do not provide bank webhooks or API keys). |
| `razorpay` | Uses Razorpay **Orders API** + **HMAC-SHA256 signature verification** + **Razorpay API payment lookup** + **webhook verification** to unlock the PDF **100% automatically**. | Use when you have a merchant account with Razorpay API keys (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`). |

## Quick Start (Windows PowerShell)

1. **Open the project folder**:
   ```powershell
   cd "C:\Users\YUVARAJ MAJI\.gemini\antigravity\scratch\upi-ppd-checkout"
   ```

2. **Copy your `.env` file and set secrets**:
   ```powershell
   Copy-Item .env.example .env
   node -e "console.log('TOKEN_SECRET=' + require('crypto').randomBytes(32).toString('hex'))"
   ```
   Paste `TOKEN_SECRET=...` into `.env`, and set your chosen **`ADMIN_PASSWORD`** (8+ characters; optional `ADMIN_EMAIL`).
   *(No long hex `ADMIN_API_KEY` required — sign in once at `/admin` and leave **Keep me signed in for 30 days** checked so `/admin` opens directly on your device.)*

3. **Copy your uploaded QR code image**:
   ```powershell
   Copy-Item "C:\Users\YUVARAJ MAJI\.gemini\antigravity\brain\3486433d-b6f1-4672-809c-caf9b63e69fe\.user_uploaded\media_1798294185618_5d595c59.jpg" ".\public\assets\upi-qr.jpg"
   ```

4. **Place your protected PDF / PPD file**:
   Copy your PDF file to `private\content.pdf`:
   ```powershell
   Copy-Item "C:\path\to\your-file.pdf" ".\private\content.pdf"
   ```
   *(Files in `private/` are never served publicly. If missing, the server generates a valid sample PDF receipt so you can test the unlock flow right away.)*

5. **Start the server** *(no `npm install` needed!)*:
   ```powershell
   node server.js
   ```
   - Checkout page: `http://127.0.0.1:3000`
   - Owner Verification Console: `http://127.0.0.1:3000/admin`

### Optional: Dynamic Amount-Locked QR Codes
If you want the backend to also generate dynamic SVG QR codes encoding the exact order amount and order ID (`upi://pay?...&am=199.00&tr=PPD-...`) when no custom QR image is present:
```powershell
npm install qrcode
```

## Switching to Automatic Verification (Razorpay API Keys)

1. Sign up for a Razorpay merchant account (Test Mode works immediately without KYC; Live Mode requires KYC).
2. Generate API keys at **Dashboard → Account & Settings → API Keys**.
3. Update `.env`:
   ```env
   PAYMENT_MODE=razorpay
   RAZORPAY_KEY_ID=rzp_test_xxxxxxxxxxxxx
   RAZORPAY_KEY_SECRET=your_secret_key
   RAZORPAY_WEBHOOK_SECRET=your_webhook_secret
   ```
4. Point a Razorpay webhook (optional for local testing, recommended for production) to:
   `https://yourdomain.com/api/webhooks/razorpay`
   listening for `payment.captured` and `order.paid`.
5. Restart `node server.js`.

## Security Controls Included

- **Server-authoritative pricing**: clients cannot supply or modify order amounts or statuses.
- **No blind auto-unlock**: submitting a UTR never unlocks content automatically in `manual_upi` mode — admin approval in `/admin` is strictly required.
- **View-only protected reader (no downloads)**:
  - No download button and no `Content-Disposition: attachment` header.
  - Renders your private 2-page document (`private/protected-document.json`) onto non-selectable HTML5 `<canvas>` pages with diagonal **forensic watermarks** (Order ID + Payment Ref/UTR + date + `DO NOT DOWNLOAD OR RECORD`) painted directly into the pixels.
  - Optional exact-PDF canvas mode: copy your original `.pdf` to `private/content.pdf` and run `npm install pdfjs-dist` to render raw PDF pages (including photos/graphics) onto watermarked `<canvas>` elements with zero browser PDF Download/Print toolbar.
  - Blocks right-click, drag, text selection, copy/cut, `Ctrl+S`/`Ctrl+P`/`Ctrl+U`/`F12`/`PrintScreen`, blanks the page under `@media print`, overrides `getDisplayMedia`, rotates a floating watermark pill, and hides the document whenever the window loses focus or switches tabs.
  - *Honest browser limitation*: standard web browsers cannot 100% block OS-level screenshots, hardware/OS screen recording (e.g., OBS, Xbox Game Bar, macOS capture), DevTools inspection, or external cameras. For absolute anti-copy control against determined buyers, rasterize PDF pages to watermarked images server-side or distribute via a native app with OS DRM (`FLAG_SECURE` on Android / Apple Screen Recording restrictions).
- **UTR replay protection**: each 12-digit UTR can only be reserved/redeemed by one order.
- **Admin-only authentication (no user login required)**:
  - Buyers visit `/` directly with **no login or sign-up button** — they immediately see your UPI ID (`9875350176-1@nyes`) and QR code, pay, and submit their 12-digit UTR number.
  - Only **Admin** has a login (`/admin`), using **`ADMIN_EMAIL`** (default: `majiyuvaraj@gmail.com`) + **`ADMIN_PASSWORD`** (or optional `ADMIN_PASSWORD_HASH` / legacy `ADMIN_API_KEY` fallback). Signing in once sets a **30-day `HttpOnly; SameSite=Strict` cookie** so `/admin` opens directly on return visits. Changing `ADMIN_PASSWORD` immediately invalidates all active admin sessions.
  - CSRF protection (`Origin`/`Host` + `Sec-Fetch-Site` check) protects all cookie-authenticated `POST` routes.
- **Per-order access key (`X-Order-Key`)**: each browser order receives a random access key (stored as a SHA-256 hash on the server) plus a hash-fragment recovery link (`#order=...&key=...`), preventing other users from guessing Order IDs to view receipts or open someone else's document.
- **Signed, short-lived content tokens**: `/api/content/info` and `/api/content/document` require `Authorization: Bearer <token>`, validating HMAC-SHA256 signature, expiration, **and** confirming order status is still `paid`.
- **Fail-closed admin & webhook endpoints**: `/admin` APIs return `503` if neither `ADMIN_PASSWORD`, `ADMIN_PASSWORD_HASH`, nor `ADMIN_API_KEY` is configured; webhooks return `503` if `RAZORPAY_WEBHOOK_SECRET` is unset. Comparisons use `crypto.timingSafeEqual` on SHA-256 digests.
- **Razorpay defense-in-depth**: verifies HMAC-SHA256 signature **plus** fetches the payment from `https://api.razorpay.com/v1/payments/:id` to double-check `status`, `order_id`, `amount`, and `currency`.
- **Strict static serving & headers**: path traversal/dotfile/symlink blocking, strict CSP (no inline scripts/styles, `object-src 'none'`), `Permissions-Policy: display-capture=()`, `X-Robots-Tag: noindex, nofollow, noarchive`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` on content endpoints, rate limiting on all API routes, and atomic JSON file writes (`data/orders.json`).

## Production Checklist

- Deploy behind HTTPS (Nginx, Caddy, Render, Railway, VPS with TLS) and set `NODE_ENV=production` in `.env` (enables HSTS).
- Use a strong 32+ byte CSPRNG value for `TOKEN_SECRET` and a strong unique `ADMIN_PASSWORD` (or `ADMIN_PASSWORD_HASH`).
- In Razorpay mode, consider tightening `validStatus` in `server.js` from `captured || authorized` to strictly `captured` once webhooks are enabled.
- Replace the file-based `lib/store.js` with Postgres/SQLite if running multiple server instances or high traffic.
