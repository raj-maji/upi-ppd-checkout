'use strict';

(function () {
  const POLL_INTERVAL_MS = 5000;

  const state = {
    config: null,
    user: null,
    orders: [],
    order: null,
    upiUri: '',
    razorpay: null,
    access: null,
    pollTimer: null,
    razorpayScriptPromise: null,
    loadedAccessToken: null,
    viewer: null,
  };

  const el = {
    merchantNameHeader: document.getElementById('merchantNameHeader'),
    merchantNameQr: document.getElementById('merchantNameQr'),
    productName: document.getElementById('productName'),
    productDescription: document.getElementById('productDescription'),
    priceDisplay: document.getElementById('priceDisplay'),
    manualAmountInline: document.getElementById('manualAmountInline'),
    previewFilename: document.getElementById('previewFilename'),
    accessStatusChip: document.getElementById('accessStatusChip'),
    lockedPreviewBox: document.getElementById('lockedPreviewBox'),
    unlockedPreviewNotice: document.getElementById('unlockedPreviewNotice'),
    orderIdDisplay: document.getElementById('orderIdDisplay'),
    startNewOrderBtn: document.getElementById('startNewOrderBtn'),

    userHeaderChip: document.getElementById('userHeaderChip'),
    userHeaderName: document.getElementById('userHeaderName'),
    userLogoutBtn: document.getElementById('userLogoutBtn'),

    stepPay: document.getElementById('stepPay'),
    stepVerify: document.getElementById('stepVerify'),
    stepUnlock: document.getElementById('stepUnlock'),

    globalAlert: document.getElementById('globalAlert'),
    sampleFileNotice: document.getElementById('sampleFileNotice'),
    myOrdersStrip: document.getElementById('myOrdersStrip'),

    manualPayPanel: document.getElementById('manualPayPanel'),
    qrImage: document.getElementById('qrImage'),
    qrFallback: document.getElementById('qrFallback'),
    qrCaption: document.getElementById('qrCaption'),
    upiIdDisplay: document.getElementById('upiIdDisplay'),
    copyUpiBtn: document.getElementById('copyUpiBtn'),
    openUpiAppBtn: document.getElementById('openUpiAppBtn'),

    userAuthGate: document.getElementById('userAuthGate'),
    tabSignIn: document.getElementById('tabSignIn'),
    tabSignUp: document.getElementById('tabSignUp'),
    userLoginForm: document.getElementById('userLoginForm'),
    loginEmailInput: document.getElementById('loginEmailInput'),
    loginPasswordInput: document.getElementById('loginPasswordInput'),
    loginSubmitBtn: document.getElementById('loginSubmitBtn'),
    userRegisterForm: document.getElementById('userRegisterForm'),
    registerNameInput: document.getElementById('registerNameInput'),
    registerEmailInput: document.getElementById('registerEmailInput'),
    registerPasswordInput: document.getElementById('registerPasswordInput'),
    registerSubmitBtn: document.getElementById('registerSubmitBtn'),

    utrSection: document.getElementById('utrSection'),
    signedInEmail: document.getElementById('signedInEmail'),
    rejectedBanner: document.getElementById('rejectedBanner'),
    utrForm: document.getElementById('utrForm'),
    utrInput: document.getElementById('utrInput'),
    submitUtrBtn: document.getElementById('submitUtrBtn'),

    razorpayPayPanel: document.getElementById('razorpayPayPanel'),
    rzMerchantName: document.getElementById('rzMerchantName'),
    rzAmount: document.getElementById('rzAmount'),
    rzEmailInput: document.getElementById('rzEmailInput'),
    payWithRazorpayBtn: document.getElementById('payWithRazorpayBtn'),
    rzConfigWarning: document.getElementById('rzConfigWarning'),

    pendingPanel: document.getElementById('pendingPanel'),
    pendingOrderId: document.getElementById('pendingOrderId'),
    pendingUtr: document.getElementById('pendingUtr'),
    pendingAmount: document.getElementById('pendingAmount'),
    pendingStatusText: document.getElementById('pendingStatusText'),
    checkStatusBtn: document.getElementById('checkStatusBtn'),
    pollHint: document.getElementById('pollHint'),

    unlockedPanel: document.getElementById('unlockedPanel'),
    paidOrderId: document.getElementById('paidOrderId'),
    paidRef: document.getElementById('paidRef'),
    paidAmount: document.getElementById('paidAmount'),
    paidVerifiedAt: document.getElementById('paidVerifiedAt'),
    viewerModeBadge: document.getElementById('viewerModeBadge'),
    refreshAccessBtn: document.getElementById('refreshAccessBtn'),
    protectedReader: document.getElementById('protectedReader'),
    protectedPagesHost: document.getElementById('protectedPagesHost'),
    floatingWatermark: document.getElementById('floatingWatermark'),
    captureShield: document.getElementById('captureShield'),
    captureShieldTitle: document.getElementById('captureShieldTitle'),
    captureShieldMessage: document.getElementById('captureShieldMessage'),
    resumeViewBtn: document.getElementById('resumeViewBtn'),
  };

  function formatInr(amount) {
    const num = Number(amount || 0);
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: Number.isInteger(num) ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(num);
  }

  function formatDate(isoString) {
    if (!isoString) return '-';
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return isoString;
    return d.toLocaleString('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  }

  function buildPublicUpiUri() {
    if (!state.config) return '#';
    const params = new URLSearchParams({
      pa: state.config.upiId,
      pn: String(state.config.merchantName || '').slice(0, 50),
      am: Number(state.config.priceInr || 0).toFixed(2),
      cu: 'INR',
      tn: state.order ? `Order ${state.order.id}` : 'PPD Payment',
    });
    if (state.order && state.order.id) params.set('tr', state.order.id);
    return `upi://pay?${params.toString().replace(/\+/g, '%20').replace(/%40/gi, '@')}`;
  }

  function showAlert(message, type) {
    if (!message) {
      el.globalAlert.classList.add('hidden');
      el.globalAlert.textContent = '';
      return;
    }
    el.globalAlert.className = `alert alert-${type || 'error'}`;
    el.globalAlert.textContent = message;
  }

  async function apiFetch(url, options) {
    const opts = Object.assign({ credentials: 'same-origin' }, options);
    const res = await fetch(url, opts);
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      const err = new Error((data && data.error) || `Request failed (HTTP ${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function stopPolling() {
    if (state.pollTimer !== null) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function startPolling() {
    stopPolling();
    state.pollTimer = setInterval(() => {
      refreshOrderStatus(true);
    }, POLL_INTERVAL_MS);
  }

  function setStepper(status) {
    [el.stepPay, el.stepVerify, el.stepUnlock].forEach((s) => s.classList.remove('active', 'done'));
    if (status === 'paid') {
      el.stepPay.classList.add('done');
      el.stepVerify.classList.add('done');
      el.stepUnlock.classList.add('active');
    } else if (status === 'pending_verification') {
      el.stepPay.classList.add('done');
      el.stepVerify.classList.add('active');
    } else {
      el.stepPay.classList.add('active');
    }
  }

  function setChip(status) {
    el.accessStatusChip.className = 'status-chip';
    if (status === 'paid') {
      el.accessStatusChip.classList.add('unlocked');
      el.accessStatusChip.textContent = 'Unlocked';
    } else if (status === 'pending_verification') {
      el.accessStatusChip.classList.add('pending');
      el.accessStatusChip.textContent = 'Pending';
    } else if (status === 'rejected') {
      el.accessStatusChip.classList.add('rejected');
      el.accessStatusChip.textContent = 'Action Needed';
    } else {
      el.accessStatusChip.classList.add('locked');
      el.accessStatusChip.textContent = 'Locked';
    }
  }

  function updateQrDisplay() {
    if (!state.config || state.config.paymentMode !== 'manual_upi') return;

    if (state.config.hasCustomQr && state.config.customQrUrl) {
      el.qrImage.src = state.config.customQrUrl;
      el.qrImage.classList.remove('hidden');
      el.qrFallback.classList.add('hidden');
      el.qrCaption.textContent = `Scan with any UPI app to pay ${state.config.merchantName}`;
      return;
    }

    if (state.config.hasDynamicQr && state.order && state.order.id) {
      el.qrImage.src = `/api/orders/${encodeURIComponent(state.order.id)}/qr.svg`;
      el.qrImage.classList.remove('hidden');
      el.qrFallback.classList.add('hidden');
      el.qrCaption.textContent = `Dynamic QR for ${formatInr(state.order.amountInr)} · Order ${state.order.id}`;
      return;
    }

    el.qrImage.classList.add('hidden');
    el.qrFallback.classList.remove('hidden');
  }

  function renderMyOrdersStrip() {
    el.myOrdersStrip.textContent = '';
    if (!state.user || state.orders.length <= 1) {
      el.myOrdersStrip.classList.add('hidden');
      return;
    }
    el.myOrdersStrip.classList.remove('hidden');
    for (const entry of state.orders) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'order-pill-btn';
      if (state.order && entry.order.id === state.order.id) btn.classList.add('active');
      const shortStatus =
        entry.order.status === 'paid'
          ? 'Approved'
          : entry.order.status === 'pending_verification'
            ? 'Pending'
            : entry.order.status === 'rejected'
              ? 'Rejected'
              : 'Unpaid';
      btn.textContent = `${entry.order.id} · ${shortStatus}`;
      btn.addEventListener('click', () => {
        applyOrderPayload(entry);
        renderMyOrdersStrip();
      });
      el.myOrdersStrip.appendChild(btn);
    }
  }

  function renderUserHeader() {
    if (state.user) {
      el.userHeaderChip.classList.remove('hidden');
      el.userHeaderName.textContent = state.user.name || state.user.email;
      el.signedInEmail.textContent = state.user.email;
    } else {
      el.userHeaderChip.classList.add('hidden');
      el.userHeaderName.textContent = 'Account';
      el.signedInEmail.textContent = '-';
    }
  }

  function renderAuthGateOrUtr() {
    const signedIn = Boolean(state.user);
    el.userAuthGate.classList.toggle('hidden', signedIn);
    el.utrSection.classList.toggle('hidden', !signedIn);
  }

  function renderState() {
    renderUserHeader();
    renderMyOrdersStrip();

    const order = state.order;
    el.orderIdDisplay.textContent = order ? order.id : state.user ? 'Creating...' : 'Sign in to generate';
    el.startNewOrderBtn.classList.toggle(
      'hidden',
      !state.user || !order || order.status === 'created'
    );

    const status = order ? order.status : 'created';
    setStepper(status);
    setChip(status);

    el.manualPayPanel.classList.add('hidden');
    el.razorpayPayPanel.classList.add('hidden');
    el.pendingPanel.classList.add('hidden');
    el.unlockedPanel.classList.add('hidden');

    const isPaid = Boolean(order && order.status === 'paid' && state.access);
    el.lockedPreviewBox.classList.toggle('hidden', isPaid);
    el.unlockedPreviewNotice.classList.toggle('hidden', !isPaid);

    if (isPaid) {
      stopPolling();
      el.unlockedPanel.classList.remove('hidden');
      el.paidOrderId.textContent = order.id;
      el.paidRef.textContent = order.paymentRef || order.submittedUtr || 'Verified';
      el.paidAmount.textContent = formatInr(order.amountInr);
      el.paidVerifiedAt.textContent = formatDate(order.verifiedAt);

      if (state.viewer && state.loadedAccessToken !== state.access.accessToken) {
        state.loadedAccessToken = state.access.accessToken;
        state.viewer
          .open(state.access.accessToken, state.access.inlinePdfUrl)
          .catch((err) => {
            state.loadedAccessToken = null;
            showAlert(err.message || 'Unable to load protected document.', 'error');
          });
      }
      return;
    }

    if (state.viewer) {
      state.viewer.clear();
      state.loadedAccessToken = null;
    }

    if (order && order.status === 'pending_verification') {
      el.pendingPanel.classList.remove('hidden');
      el.pendingOrderId.textContent = order.id;
      el.pendingUtr.textContent = order.submittedUtr || '-';
      el.pendingAmount.textContent = formatInr(order.amountInr);
      el.pendingStatusText.textContent = 'Awaiting admin approval';
      startPolling();
      return;
    }

    stopPolling();

    const activeMode = order ? order.paymentMode : state.config ? state.config.paymentMode : 'manual_upi';
    if (activeMode === 'razorpay' && state.user) {
      el.razorpayPayPanel.classList.remove('hidden');
      el.rzMerchantName.textContent = state.config.merchantName;
      el.rzAmount.textContent = formatInr(order ? order.amountInr : state.config.priceInr);
      el.rzEmailInput.value = state.user.email;
      el.rzConfigWarning.classList.toggle('hidden', Boolean(state.config.razorpayConfigured));
      el.payWithRazorpayBtn.disabled = !state.config.razorpayConfigured || !state.razorpay;
      return;
    }

    // Default: always show UPI ID & QR code right on first visit!
    el.manualPayPanel.classList.remove('hidden');
    el.upiIdDisplay.textContent = state.config.upiId;
    el.manualAmountInline.textContent = formatInr(order ? order.amountInr : state.config.priceInr);
    el.openUpiAppBtn.href = state.upiUri || buildPublicUpiUri();
    updateQrDisplay();
    renderAuthGateOrUtr();

    if (order && order.status === 'rejected' && order.rejectionReason) {
      el.rejectedBanner.classList.remove('hidden');
      el.rejectedBanner.textContent = `Previous submission was rejected: ${order.rejectionReason}`;
    } else {
      el.rejectedBanner.classList.add('hidden');
      el.rejectedBanner.textContent = '';
    }
  }

  function applyOrderPayload(payload) {
    state.order = payload.order;
    state.upiUri = payload.upiUri || buildPublicUpiUri();
    state.razorpay = payload.razorpay || null;
    state.access = payload.access || null;

    const idx = state.orders.findIndex((o) => o.order.id === payload.order.id);
    if (idx >= 0) state.orders[idx] = payload;
    else state.orders.unshift(payload);

    renderState();
  }

  async function createNewOrder() {
    showAlert('');
    const payload = await apiFetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    applyOrderPayload(payload);
  }

  async function loadUserOrdersAndSelect() {
    const data = await apiFetch('/api/my/orders');
    state.orders = Array.isArray(data.orders) ? data.orders : [];

    // Prefer an approved order, then pending verification, then newest unpaid matching current mode/price
    const paid = state.orders.find((o) => o.order.status === 'paid');
    if (paid) return applyOrderPayload(paid);

    const pending = state.orders.find((o) => o.order.status === 'pending_verification');
    if (pending) return applyOrderPayload(pending);

    const rejected = state.orders.find((o) => o.order.status === 'rejected');
    if (rejected) return applyOrderPayload(rejected);

    const reusable = state.orders.find(
      (o) =>
        o.order.status === 'created' &&
        o.order.paymentMode === state.config.paymentMode &&
        o.order.amountPaise === state.config.pricePaise
    );
    if (reusable) return applyOrderPayload(reusable);

    await createNewOrder();
  }

  async function refreshOrderStatus(silent) {
    if (!state.user || !state.order) return;
    if (!silent) {
      el.checkStatusBtn.disabled = true;
      el.checkStatusBtn.textContent = 'Checking...';
      showAlert('');
    }
    try {
      const payload = await apiFetch(`/api/orders/${encodeURIComponent(state.order.id)}/status`);
      applyOrderPayload(payload);
      if (state.order.status === 'pending_verification') {
        el.pollHint.textContent = `Last checked at ${new Date().toLocaleTimeString('en-IN')}. Auto-checking every 5s...`;
      }
    } catch (err) {
      if (err.status === 401) {
        stopPolling();
        state.user = null;
        state.order = null;
        state.orders = [];
        state.access = null;
        renderState();
        showAlert('Your session expired. Please sign in again.', 'warning');
      } else if (!silent) {
        showAlert(err.message, 'error');
      }
    } finally {
      if (!silent) {
        el.checkStatusBtn.disabled = false;
        el.checkStatusBtn.textContent = 'Check Verification Status Now';
      }
    }
  }

  async function copyText(text, btn, defaultLabel, doneLabel) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const temp = document.createElement('textarea');
      temp.value = text;
      temp.setAttribute('readonly', '');
      temp.className = 'sr-copy-buffer';
      document.body.appendChild(temp);
      temp.select();
      document.execCommand('copy');
      document.body.removeChild(temp);
    }
    btn.textContent = doneLabel;
    setTimeout(() => {
      btn.textContent = defaultLabel;
    }, 1800);
  }

  function switchAuthTab(mode) {
    const isSignIn = mode === 'signin';
    el.tabSignIn.classList.toggle('active', isSignIn);
    el.tabSignIn.setAttribute('aria-selected', String(isSignIn));
    el.tabSignUp.classList.toggle('active', !isSignIn);
    el.tabSignUp.setAttribute('aria-selected', String(!isSignIn));
    el.userLoginForm.classList.toggle('hidden', !isSignIn);
    el.userRegisterForm.classList.toggle('hidden', isSignIn);
    showAlert('');
  }

  function loadRazorpayScript() {
    if (window.Razorpay) return Promise.resolve();
    if (state.razorpayScriptPromise) return state.razorpayScriptPromise;
    state.razorpayScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.async = true;
      script.onload = resolve;
      script.onerror = () => reject(new Error('Failed to load Razorpay Checkout script.'));
      document.head.appendChild(script);
    });
    return state.razorpayScriptPromise;
  }

  async function handleRazorpayClick() {
    if (!state.razorpay || !state.order) return;
    showAlert('');
    el.payWithRazorpayBtn.disabled = true;
    el.payWithRazorpayBtn.textContent = 'Opening Checkout...';
    try {
      await loadRazorpayScript();
      const options = {
        key: state.razorpay.keyId,
        amount: state.razorpay.amountPaise,
        currency: state.razorpay.currency,
        name: state.razorpay.merchantName,
        description: state.razorpay.productName,
        order_id: state.razorpay.gatewayOrderId,
        prefill: { email: el.rzEmailInput.value.trim() },
        theme: { color: '#0f172a' },
        handler: async function (response) {
          showAlert('Verifying transaction signature with server...', 'info');
          try {
            const verified = await apiFetch('/api/gateway/verify', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                orderId: state.order.id,
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
              }),
            });
            showAlert('');
            applyOrderPayload(verified);
          } catch (err) {
            showAlert(err.message, 'error');
            el.payWithRazorpayBtn.disabled = false;
            el.payWithRazorpayBtn.textContent = 'Pay Now with UPI / QR';
          }
        },
        modal: {
          ondismiss: function () {
            el.payWithRazorpayBtn.disabled = false;
            el.payWithRazorpayBtn.textContent = 'Pay Now with UPI / QR';
          },
        },
      };
      const rz = new window.Razorpay(options);
      rz.on('payment.failed', function (evt) {
        showAlert((evt && evt.error && evt.error.description) || 'Payment failed. Please try again.', 'error');
      });
      rz.open();
    } catch (err) {
      showAlert(err.message, 'error');
      el.payWithRazorpayBtn.disabled = false;
      el.payWithRazorpayBtn.textContent = 'Pay Now with UPI / QR';
    }
  }

  function applyConfigToUi(cfg) {
    el.merchantNameHeader.textContent = cfg.merchantName;
    el.merchantNameQr.textContent = cfg.merchantName;
    el.productName.textContent = cfg.productName;
    el.productDescription.textContent = cfg.productDescription;
    el.priceDisplay.textContent = formatInr(cfg.priceInr);
    el.manualAmountInline.textContent = formatInr(cfg.priceInr);
    el.previewFilename.textContent = `${cfg.contentDownloadName || 'PPD-Document.pdf'} (View Only)`;
    el.upiIdDisplay.textContent = cfg.upiId;
    el.sampleFileNotice.classList.toggle('hidden', Boolean(cfg.hasCustomContentFile));
  }

  async function init() {
    if (typeof window.ProtectedViewer === 'function') {
      state.viewer = new window.ProtectedViewer({
        container: el.protectedReader,
        pagesHost: el.protectedPagesHost,
        shield: el.captureShield,
        shieldTitle: el.captureShieldTitle,
        shieldMessage: el.captureShieldMessage,
        resumeBtn: el.resumeViewBtn,
        floatingWm: el.floatingWatermark,
        modeBadge: el.viewerModeBadge,
      });
    }

    el.qrImage.addEventListener('error', () => {
      el.qrImage.classList.add('hidden');
      el.qrFallback.classList.remove('hidden');
    });

    el.copyUpiBtn.addEventListener('click', () => {
      copyText(state.config ? state.config.upiId : el.upiIdDisplay.textContent, el.copyUpiBtn, 'Copy ID', 'Copied!');
    });

    el.tabSignIn.addEventListener('click', () => switchAuthTab('signin'));
    el.tabSignUp.addEventListener('click', () => switchAuthTab('signup'));

    el.userLoginForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      showAlert('');
      el.loginSubmitBtn.disabled = true;
      el.loginSubmitBtn.textContent = 'Signing in...';
      try {
        const res = await apiFetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: el.loginEmailInput.value.trim(),
            password: el.loginPasswordInput.value,
          }),
        });
        state.user = res.user;
        el.loginPasswordInput.value = '';
        await loadUserOrdersAndSelect();
      } catch (err) {
        showAlert(err.message, 'error');
      } finally {
        el.loginSubmitBtn.disabled = false;
        el.loginSubmitBtn.textContent = 'Sign In to Continue';
      }
    });

    el.userRegisterForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      showAlert('');
      el.registerSubmitBtn.disabled = true;
      el.registerSubmitBtn.textContent = 'Creating account...';
      try {
        const res = await apiFetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: el.registerNameInput.value.trim(),
            email: el.registerEmailInput.value.trim(),
            password: el.registerPasswordInput.value,
          }),
        });
        state.user = res.user;
        el.registerPasswordInput.value = '';
        await loadUserOrdersAndSelect();
      } catch (err) {
        showAlert(err.message, 'error');
      } finally {
        el.registerSubmitBtn.disabled = false;
        el.registerSubmitBtn.textContent = 'Create Account & Continue';
      }
    });

    el.userLogoutBtn.addEventListener('click', async () => {
      stopPolling();
      try {
        await apiFetch('/api/auth/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
      } catch {
        // Clear client view even if network request fails
      }
      state.user = null;
      state.orders = [];
      state.order = null;
      state.access = null;
      state.upiUri = '';
      state.loadedAccessToken = null;
      if (state.viewer) state.viewer.clear();
      showAlert('');
      renderState();
    });

    el.checkStatusBtn.addEventListener('click', () => refreshOrderStatus(false));
    el.refreshAccessBtn.addEventListener('click', async () => {
      el.refreshAccessBtn.disabled = true;
      await refreshOrderStatus(true);
      el.refreshAccessBtn.disabled = false;
    });

    el.startNewOrderBtn.addEventListener('click', async () => {
      stopPolling();
      state.access = null;
      state.razorpay = null;
      state.loadedAccessToken = null;
      if (state.viewer) state.viewer.clear();
      try {
        await createNewOrder();
      } catch (err) {
        showAlert(err.message, 'error');
      }
    });

    el.utrForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!state.user || !state.order) return;
      showAlert('');

      const utr = el.utrInput.value.replace(/\s+/g, '');
      if (!/^\d{12}$/.test(utr)) {
        showAlert('Please enter exactly 12 digits for your UPI Reference / UTR number.', 'error');
        el.utrInput.focus();
        return;
      }

      el.submitUtrBtn.disabled = true;
      el.submitUtrBtn.textContent = 'Submitting...';
      try {
        const updated = await apiFetch(
          `/api/orders/${encodeURIComponent(state.order.id)}/submit-utr`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ utr }),
          }
        );
        el.utrInput.value = '';
        applyOrderPayload(updated);
      } catch (err) {
        showAlert(err.message, 'error');
      } finally {
        el.submitUtrBtn.disabled = false;
        el.submitUtrBtn.textContent = 'Submit Payment for Verification';
      }
    });

    el.payWithRazorpayBtn.addEventListener('click', handleRazorpayClick);

    try {
      const [cfg, me] = await Promise.all([apiFetch('/api/config'), apiFetch('/api/auth/me')]);
      state.config = cfg;
      state.user = me.user || null;
      applyConfigToUi(cfg);

      if (state.user) {
        await loadUserOrdersAndSelect();
      } else {
        renderState();
      }
    } catch (err) {
      el.orderIdDisplay.textContent = 'Unavailable';
      showAlert(err.message || 'Unable to connect to payment backend.', 'error');
    }
  }

  init();
})();
