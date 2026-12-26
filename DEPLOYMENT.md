# Hosting via GitHub

## Why GitHub Pages Alone Cannot Host This Site

**GitHub Pages** only serves static files (`HTML`, `CSS`, `JS`). This checkout site needs a live Node.js backend (`server.js`) to:
- Create server-authoritative payment orders and keep `PRODUCT_PRICE_INR` safe
- Store orders and prevent UTR reuse (`data/orders.json`)
- Protect `ADMIN_API_KEY`, `TOKEN_SECRET`, and Razorpay secrets in environment variables
- Keep your PDF / protected document hidden inside `private/` until payment is approved by admin

> **Warning:** Never push `.env`, `data/`, `private/content.pdf`, or `private/protected-document.json` to a public GitHub repository. Your `.gitignore` already excludes all of them.

The proper setup is: **Private GitHub Repo → Connected Node.js Host (Render or Railway)**. Every time you push to `main`, your live HTTPS website updates automatically.

---

## Step 1 — Push Your Code to a Private GitHub Repository

Run these commands in Windows PowerShell inside `C:\Users\YUVARAJ MAJI\.gemini\antigravity\scratch\upi-ppd-checkout`:

```powershell
# 1. Initialize Git (if not already initialized)
git init -b main

# 2. Verify NO secrets or private PDF files are staged
git status
# Make sure .env, data/, private/content.pdf, and private/protected-document.json do NOT appear!

# 3. Stage and commit
git add .
git commit -m "Initial commit: UPI PPD checkout"

# 4. Create a PRIVATE GitHub repo (using gh CLI, or create one at github.com/new)
gh repo create raj-maji/upi-ppd-checkout --private --source=. --remote=origin --push
```

If you prefer creating the repo manually at https://github.com/new (choose **Private**), replace step 4 with:
```powershell
git remote add origin https://github.com/raj-maji/upi-ppd-checkout.git
git push -u origin main
```

---

## Step 2A — Deploy with Render (Recommended Blueprint)

This repo already includes [`render.yaml`](./render.yaml).

1. Go to https://dashboard.render.com and sign in with **GitHub**.
2. Click **New + → Blueprint**.
3. Select your private repo `raj-maji/upi-ppd-checkout`.
4. Render reads `render.yaml` automatically and sets:
   - `NODE_ENV=production`, `HOST=0.0.0.0`, `TRUST_PROXY=true`
   - `TOKEN_SECRET` (fresh random secret generated automatically)
   - `ADMIN_EMAIL` (`majiyuvaraj@gmail.com`) and `ADMIN_PASSWORD` — type your chosen password (8+ chars) when prompted
   - Health check at `/healthz`
5. Click **Apply**.
6. Once live, open `https://your-app.onrender.com/admin`, sign in once with `majiyuvaraj@gmail.com` and your `ADMIN_PASSWORD`, and leave **Keep me signed in for 30 days** checked so `/admin` opens directly afterward!

> **Important about storage on Render:**
> The free tier uses an **ephemeral filesystem** (orders in `data/orders.json` reset when the service sleeps/redeploys). For real paid orders:
> - Upgrade to a paid instance and uncomment the `disk:` block in `render.yaml` (mounted at `/var/data`),
> - Set `DATA_DIR=/var/data`, `CONTENT_FILE_PATH=/var/data/content.pdf`, and `PROTECTED_DOC_PATH=/var/data/protected-document.json`,
> - Upload your protected PDF (`content.pdf`) or `protected-document.json` to `/var/data` via Render Shell (so it is never stored in Git!).

---

## Step 2B — Deploy with Railway (Alternative)

1. Go to https://railway.com and sign in with **GitHub**.
2. **New Project → Deploy from GitHub repo** → choose `raj-maji/upi-ppd-checkout`.
3. Railway detects [`Procfile`](./Procfile) (`web: node server.js`).
4. Add a **Volume** mounted at `/var/data`.
5. In **Variables**, set:
   ```env
   NODE_ENV=production
   HOST=0.0.0.0
   TRUST_PROXY=true
   PAYMENT_MODE=manual_upi
   UPI_ID=9875350176-1@nyes
   MERCHANT_NAME=Yuvaraj Maji
   PRODUCT_NAME=PPD Digital Access (PDF)
   PRODUCT_PRICE_INR=199
   TOKEN_SECRET=<generate fresh 64-char hex>
   ADMIN_PASSWORD=<your chosen strong admin password, 8+ chars>
   # ADMIN_EMAIL=you@example.com  (optional)
   DATA_DIR=/var/data
   CONTENT_FILE_PATH=/var/data/content.pdf
   PROTECTED_DOC_PATH=/var/data/protected-document.json
   ```
6. Upload your protected file into `/var/data` using Railway CLI/SSH so paid content stays completely outside Git.

---

## Note on Automatic `git ls-files` Protection

The included [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) runs on every push to `main`:
- Syntax-checks all backend & frontend JavaScript files with `node --check`.
- Fails the build immediately if `.env`, `data/`, or any private file other than `private/.gitkeep` is accidentally committed.
