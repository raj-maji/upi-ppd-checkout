'use strict';

(function () {
  const STORAGE_KEY = 'ppd_checkout_session_v1';
  const POLL_INTERVAL_MS = 5000;

  const state = {
    config: null,
    order: null,
    orderAccessKey: null,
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

    stepPay: document.getElementById('stepPay'),
    stepVerify: document.getElementById('stepVerify'),
    stepUnlock: document.getElementById('stepUnlock'),

    globalAlert: document.getElementById('globalAlert'),
    sampleFileNotice: document.getElementById('sampleFileNotice'),

    manualPayPanel: document.getElementById('manualPayPanel'),
    qrImage: document.getElementById('qrImage'),
    qrFallback: document.getElementById('qrFallback'),
    qrCaption: document.getElementById('qrCaption'),
    upiIdDisplay: document.getElementById('upiIdDisplay'),
    copyUpiBtn: document.getElementById('copyUpiBtn'),
    openUpiAppBtn: document.getElementById('openUpiAppBtn'),
    rejectedBanner: document.getElementById('rejectedBanner'),
    utrForm: document.getElementById('utrForm'),
    utrInput: document.getElementById('utrInput'),
    buyerEmailInput: document.getElementById('buyerEmailInput'),
    buyerNameInput: document.getElementById('buyerNameInput'),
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
    copyRecoveryBtnPending: document.getElementById('copyRecoveryBtnPending'),

    unlockedPanel: document.getElementById('unlockedPanel'),
    paidOrderId: document.getElementById('paidOrderId'),
    paidRef: document.getElementById('paidRef'),
    paidAmount: document.getElementById('paidAmount'),
    paidVerifiedAt: document.getElementById('paidVerifiedAt'),
    viewerModeBadge: document.getElementById('viewerModeBadge'),
    refreshAccessBtn: document.getElementById('refreshAccessBtn'),
    copyRecoveryBtnPaid: document.getElementById('copyRecoveryBtnPaid'),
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

  function showAlert(message, type) {
    if (!message) {
      el.globalAlert.classList.add('hidden');
      el.globalAlert.textContent = '';
      return;
    }
    el.globalAlert.className = `alert alert-${type || 'error'}`;
    el.globalAlert.textContent = message;
  }

  function saveSession(orderId, orderAccessKey) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ orderId, orderAccessKey }));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }

  function loadSession() {
    // Check URL hash fragment first (never sent to server or Referer header)
    const hash = window.location.hash || '';
    if (hash.startsWith('#order=')) {
      const params = new URLSearchParams(hash.slice(1));
      const orderId = params.get('order') || '';
      const orderAccessKey = params.get('key') || '';
      if (orderId && orderAccessKey) {
        saveSession(orderId, orderAccessKey);
        if (window.history && window.history.replaceState) {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        }
        return { orderId, orderAccessKey };
      }
    }

    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.orderId === 'string' && typeof parsed.orderAccessKey === 'string') {
        return parsed;
      }
    } catch {
      // Ignore malformed storage
    }
    return null;
  }

  function clearSession() {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore
    }
  }

  async function apiFetch(url, options) {
    const res = await fetch(url, options);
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
    const steps = [el.stepPay, el.stepVerify, el.stepUnlock];
    steps.forEach((s) => s.classList.remove('active', 'done'));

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

  function renderOrderState() {
    const order = state.order;
    if (!order) return;

    el.orderIdDisplay.textContent = order.id;
    el.startNewOrderBtn.classList.toggle('hidden', order.status === 'created' && order.paymentMode === state.config.paymentMode);

    setStepper(order.status);
    setChip(order.status);

    el.manualPayPanel.classList.add('hidden');
    el.razorpayPayPanel.classList.add('hidden');
    el.pendingPanel.classList.add('hidden');
    el.unlockedPanel.classList.add('hidden');

    const isPaid = order.status === 'paid';
    el.lockedPreviewBox.classList.toggle('hidden', isPaid);
    el.unlockedPreviewNotice.classList.toggle('hidden', !isPaid);

    if (isPaid && state.access) {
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

    if (order.status === 'pending_verification') {
      el.pendingPanel.classList.remove('hidden');
      el.pendingOrderId.textContent = order.id;
      el.pendingUtr.textContent = order.submittedUtr || '-';
      el.pendingAmount.textContent = formatInr(order.amountInr);
      el.pendingStatusText.textContent = 'Awaiting owner verification';
      startPolling();
      return;
    }

    stopPolling();

    if (order.paymentMode === 'razorpay') {
      el.razorpayPayPanel.classList.remove('hidden');
      el.rzMerchantName.textContent = state.config.merchantName;
      el.rzAmount.textContent = formatInr(order.amountInr);
      el.rzConfigWarning.classList.toggle('hidden', Boolean(state.config.razorpayConfigured));
      el.payWithRazorpayBtn.disabled = !state.config.razorpayConfigured || !state.razorpay;
      return;
    }

    el.manualPayPanel.classList.remove('hidden');
    el.upiIdDisplay.textContent = state.config.upiId;
    el.manualAmountInline.textContent = formatInr(order.amountInr);
    if (state.upiUri) {
      el.openUpiAppBtn.href = state.upiUri;
    }
    updateQrDisplay();

    if (order.status === 'rejected' && order.rejectionReason) {
      el.rejectedBanner.classList.remove('hidden');
      el.rejectedBanner.textContent = `Previous submission was rejected: ${order.rejectionReason}`;
    } else {
      el.rejectedBanner.classList.add('hidden');
      el.rejectedBanner.textContent = '';
    }
  }

  function applyOrderPayload(payload) {
    state.order = payload.order;
    if (payload.orderAccessKey) {
      state.orderAccessKey = payload.orderAccessKey;
      saveSession(payload.order.id, payload.orderAccessKey);
    }
    if (payload.upiUri) state.upiUri = payload.upiUri;
    if (payload.razorpay) state.razorpay = payload.razorpay;
    if (payload.access) state.access = payload.access;
    renderOrderState();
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

  async function refreshOrderStatus(silent) {
    if (!state.order || !state.orderAccessKey) return;
    if (!silent) {
      el.checkStatusBtn.disabled = true;
      el.checkStatusBtn.textContent = 'Checking...';
      showAlert('');
    }

    try {
      const payload = await apiFetch(
        `/api/orders/${encodeURIComponent(state.order.id)}/status`,
        {
          headers: { 'X-Order-Key': state.orderAccessKey },
        }
      );
      applyOrderPayload(payload);
      if (state.order.status === 'pending_verification') {
        el.pollHint.textContent = `Last checked at ${new Date().toLocaleTimeString('en-IN')}. Auto-checking every 5s...`;
      }
    } catch (err) {
      if (err.status === 404 || err.status === 403 || err.status === 401) {
        stopPolling();
        clearSession();
        state.order = null;
        state.orderAccessKey = null;
        if (!silent) {
          showAlert('Your previous order session expired. Starting a fresh order...', 'warning');
          await createNewOrder();
        }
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

  function buildRecoveryUrl() {
    if (!state.order || !state.orderAccessKey) return window.location.href;
    const base = window.location.origin + window.location.pathname;
    const params = new URLSearchParams({
      order: state.order.id,
      key: state.orderAccessKey,
    });
    return `${base}#${params.toString()}`;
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
    if (!state.razorpay || !state.order || !state.orderAccessKey) return;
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
        prefill: {
          email: el.rzEmailInput.value.trim(),
        },
        theme: { color: '#0f172a' },
        handler: async function (response) {
          showAlert('Verifying transaction signature with server...', 'info');
          try {
            const verified = await apiFetch('/api/gateway/verify', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Order-Key': state.orderAccessKey,
              },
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
        const desc = (evt && evt.error && evt.error.description) || 'Payment failed. Please try again.';
        showAlert(desc, 'error');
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
    el.previewFilename.textContent = cfg.contentDownloadName || 'PPD-Document.pdf';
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

    el.copyRecoveryBtnPending.addEventListener('click', () => {
      copyText(buildRecoveryUrl(), el.copyRecoveryBtnPending, 'Copy Link', 'Copied!');
    });

    el.copyRecoveryBtnPaid.addEventListener('click', () => {
      copyText(buildRecoveryUrl(), el.copyRecoveryBtnPaid, 'Copy Receipt Link', 'Copied!');
    });

    el.checkStatusBtn.addEventListener('click', () => refreshOrderStatus(false));
    el.refreshAccessBtn.addEventListener('click', async () => {
      el.refreshAccessBtn.disabled = true;
      await refreshOrderStatus(true);
      el.refreshAccessBtn.disabled = false;
    });

    el.startNewOrderBtn.addEventListener('click', async () => {
      if (state.order && state.order.status === 'paid') {
        const ok = window.confirm('Start a new order? Make sure you have saved your receipt link first.');
        if (!ok) return;
      }
      stopPolling();
      clearSession();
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
      if (!state.order || !state.orderAccessKey) return;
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
            headers: {
              'Content-Type': 'application/json',
              'X-Order-Key': state.orderAccessKey,
            },
            body: JSON.stringify({
              utr,
              email: el.buyerEmailInput.value.trim(),
              buyerName: el.buyerNameInput.value.trim(),
            }),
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
      state.config = await apiFetch('/api/config');
      applyConfigToUi(state.config);

      const saved = loadSession();
      if (saved) {
        try {
          const existing = await apiFetch(
            `/api/orders/${encodeURIComponent(saved.orderId)}/status`,
            {
              headers: { 'X-Order-Key': saved.orderAccessKey },
            }
          );
          if (existing && existing.order) {
            const isStaleUnpaid =
              existing.order.status === 'created' &&
              (existing.order.paymentMode !== state.config.paymentMode ||
                existing.order.amountPaise !== state.config.pricePaise);
            if (!isStaleUnpaid) {
              state.orderAccessKey = saved.orderAccessKey;
              applyOrderPayload(existing);
              return;
            }
            clearSession();
          }
        } catch {
          clearSession();
        }
      }

      await createNewOrder();
    } catch (err) {
      el.orderIdDisplay.textContent = 'Unavailable';
      showAlert(err.message || 'Unable to connect to payment backend.', 'error');
    }
  }

  init();
})();
