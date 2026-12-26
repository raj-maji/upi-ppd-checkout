'use strict';

(function () {
  const REFRESH_INTERVAL_MS = 10000;

  const state = {
    orders: [],
    filter: 'pending_verification',
    timer: null,
    requiresEmail: true,
    configured: true,
    configIssue: null,
  };

  const el = {
    adminAlert: document.getElementById('adminAlert'),
    loginPanel: document.getElementById('loginPanel'),
    loginInlineAlert: document.getElementById('loginInlineAlert'),
    loginSubtitle: document.getElementById('loginSubtitle'),
    loginForm: document.getElementById('loginForm'),
    adminEmailField: document.getElementById('adminEmailField'),
    adminEmailInput: document.getElementById('adminEmailInput'),
    adminPasswordLabel: document.getElementById('adminPasswordLabel'),
    adminPasswordInput: document.getElementById('adminPasswordInput'),
    rememberMeInput: document.getElementById('rememberMeInput'),
    loginBtn: document.getElementById('loginBtn'),
    dashboardPanel: document.getElementById('dashboardPanel'),
    logoutBtn: document.getElementById('logoutBtn'),

    statPending: document.getElementById('statPending'),
    statPaid: document.getElementById('statPaid'),
    statRevenue: document.getElementById('statRevenue'),
    statRejected: document.getElementById('statRejected'),

    refreshOrdersBtn: document.getElementById('refreshOrdersBtn'),
    ordersList: document.getElementById('ordersList'),
    tabs: Array.from(document.querySelectorAll('.tab-btn')),
  };

  function showAlert(message, type) {
    if (!message) {
      el.adminAlert.classList.add('hidden');
      el.adminAlert.textContent = '';
      if (el.loginInlineAlert) {
        el.loginInlineAlert.classList.add('hidden');
        el.loginInlineAlert.textContent = '';
      }
      return;
    }
    const cls = `alert alert-${type || 'error'}`;
    el.adminAlert.className = cls;
    el.adminAlert.textContent = message;
    if (el.loginInlineAlert && !el.loginPanel.classList.contains('hidden')) {
      el.loginInlineAlert.className = cls;
      el.loginInlineAlert.textContent = message;
    }
  }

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

  function statusLabel(status) {
    if (status === 'paid') return { text: 'Paid', cls: 'unlocked' };
    if (status === 'pending_verification') return { text: 'Pending', cls: 'pending' };
    if (status === 'rejected') return { text: 'Rejected', cls: 'rejected' };
    return { text: 'Created', cls: 'locked' };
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

  function stopAutoRefresh() {
    if (state.timer !== null) {
      clearInterval(state.timer);
      state.timer = null;
    }
  }

  function startAutoRefresh() {
    stopAutoRefresh();
    state.timer = setInterval(() => {
      loadOrders(true);
    }, REFRESH_INTERVAL_MS);
  }

  function showLogin(message) {
    stopAutoRefresh();
    state.orders = [];
    el.dashboardPanel.classList.add('hidden');
    el.logoutBtn.classList.add('hidden');
    el.loginPanel.classList.remove('hidden');
    el.adminPasswordInput.value = '';
    if (message) showAlert(message, 'error');
  }

  function makeMetaCell(labelText, valueText, isMono) {
    const cell = document.createElement('div');
    const label = document.createElement('span');
    label.className = 'meta-label';
    label.textContent = labelText;
    const value = document.createElement('strong');
    if (isMono) value.className = 'mono';
    value.textContent = valueText || '-';
    cell.appendChild(label);
    cell.appendChild(value);
    return cell;
  }

  function renderOrders() {
    el.ordersList.textContent = '';

    const filtered =
      state.filter === 'all'
        ? state.orders
        : state.orders.filter((order) => order.status === state.filter);

    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'card empty-state';
      empty.textContent = 'No orders in this category yet.';
      el.ordersList.appendChild(empty);
      return;
    }

    for (const order of filtered) {
      const card = document.createElement('article');
      card.className = 'order-row-card';

      const top = document.createElement('div');
      top.className = 'order-row-top';

      const idEl = document.createElement('strong');
      idEl.className = 'mono';
      idEl.textContent = order.id;

      const badge = document.createElement('span');
      const info = statusLabel(order.status);
      badge.className = `status-chip ${info.cls}`;
      badge.textContent = info.text;

      top.appendChild(idEl);
      top.appendChild(badge);
      card.appendChild(top);

      const meta = document.createElement('div');
      meta.className = 'order-row-meta';

      const utrCell = document.createElement('div');
      const utrLabel = document.createElement('span');
      utrLabel.className = 'meta-label';
      utrLabel.textContent = order.paymentMode === 'razorpay' ? 'Gateway Ref' : 'UTR / Ref No.';
      const utrWrap = document.createElement('div');
      utrWrap.className = 'utr-inline';
      const utrVal = document.createElement('strong');
      utrVal.className = 'mono';
      const displayRef = order.submittedUtr || order.paymentRef || '-';
      utrVal.textContent = displayRef;
      utrWrap.appendChild(utrVal);

      if (displayRef !== '-') {
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'small-link-btn';
        copyBtn.textContent = 'Copy';
        copyBtn.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(displayRef);
            copyBtn.textContent = 'Copied';
            setTimeout(() => {
              copyBtn.textContent = 'Copy';
            }, 1500);
          } catch {
            // Clipboard unavailable
          }
        });
        utrWrap.appendChild(copyBtn);
      }

      utrCell.appendChild(utrLabel);
      utrCell.appendChild(utrWrap);

      meta.appendChild(utrCell);
      meta.appendChild(makeMetaCell('Amount', formatInr(order.amountInr), false));
      meta.appendChild(
        makeMetaCell(
          'Buyer',
          [order.buyerName, order.email].filter(Boolean).join(' · ') || 'Account User',
          false
        )
      );
      meta.appendChild(
        makeMetaCell(
          order.status === 'paid' ? 'Verified At' : 'Updated At',
          formatDate(order.verifiedAt || order.utrSubmittedAt || order.createdAt),
          false
        )
      );
      card.appendChild(meta);

      if (order.rejectionReason) {
        const note = document.createElement('div');
        note.className = 'field-hint';
        note.textContent = `Rejection reason: ${order.rejectionReason}`;
        card.appendChild(note);
      } else if (order.adminNote) {
        const note = document.createElement('div');
        note.className = 'field-hint';
        note.textContent = `Note: ${order.adminNote}`;
        card.appendChild(note);
      }

      if (order.status !== 'paid') {
        const actions = document.createElement('div');
        actions.className = 'order-row-actions';

        const approveBtn = document.createElement('button');
        approveBtn.type = 'button';
        approveBtn.className = 'btn btn-success btn-sm';
        approveBtn.textContent = 'Approve & Unlock PPD';
        approveBtn.addEventListener('click', () => handleApprove(order, approveBtn));
        actions.appendChild(approveBtn);

        if (order.status === 'pending_verification') {
          const rejectBtn = document.createElement('button');
          rejectBtn.type = 'button';
          rejectBtn.className = 'btn btn-danger-outline btn-sm';
          rejectBtn.textContent = 'Reject';
          rejectBtn.addEventListener('click', () => handleReject(order, rejectBtn));
          actions.appendChild(rejectBtn);
        }

        card.appendChild(actions);
      }

      el.ordersList.appendChild(card);
    }
  }

  async function handleApprove(order, btn) {
    const confirmMsg = order.submittedUtr
      ? `Confirm you received ${formatInr(order.amountInr)} with UTR ${order.submittedUtr} for order ${order.id}?`
      : `Approve order ${order.id} (${formatInr(order.amountInr)}) without a buyer-submitted UTR?`;
    if (!window.confirm(confirmMsg)) return;

    btn.disabled = true;
    showAlert('');
    try {
      await apiFetch(`/api/admin/orders/${encodeURIComponent(order.id)}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: 'Verified via bank/UPI app' }),
      });
      await loadOrders(true);
      showAlert(`Order ${order.id} approved. The buyer can now open the view-only PPD.`, 'success');
    } catch (err) {
      showAlert(err.message, 'error');
      btn.disabled = false;
    }
  }

  async function handleReject(order, btn) {
    const reason = window.prompt(
      'Enter rejection reason shown to the buyer:',
      'UTR could not be matched with a received payment. Please verify and resubmit.'
    );
    if (reason === null) return;

    btn.disabled = true;
    showAlert('');
    try {
      await apiFetch(`/api/admin/orders/${encodeURIComponent(order.id)}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      await loadOrders(true);
      showAlert(`Order ${order.id} marked as rejected.`, 'warning');
    } catch (err) {
      showAlert(err.message, 'error');
      btn.disabled = false;
    }
  }

  async function loadOrders(silent) {
    if (!silent) el.refreshOrdersBtn.disabled = true;
    try {
      const data = await apiFetch('/api/admin/orders');
      state.orders = Array.isArray(data.orders) ? data.orders : [];
      el.statPending.textContent = String(data.stats.pendingCount || 0);
      el.statPaid.textContent = String(data.stats.paidCount || 0);
      el.statRevenue.textContent = formatInr(data.stats.revenueInr || 0);
      el.statRejected.textContent = String(data.stats.rejectedCount || 0);

      el.loginPanel.classList.add('hidden');
      el.dashboardPanel.classList.remove('hidden');
      el.logoutBtn.classList.remove('hidden');
      renderOrders();
      startAutoRefresh();
      return true;
    } catch (err) {
      if (err.status === 401 || err.status === 503 || err.status === 429) {
        showLogin(err.message);
      } else {
        showAlert(err.message, 'error');
      }
      return false;
    } finally {
      if (!silent) el.refreshOrdersBtn.disabled = false;
    }
  }

  async function init() {
    el.tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        state.filter = tab.dataset.filter || 'pending_verification';
        el.tabs.forEach((t) => {
          const active = t === tab;
          t.classList.toggle('active', active);
          t.setAttribute('aria-selected', String(active));
        });
        renderOrders();
      });
    });

    el.refreshOrdersBtn.addEventListener('click', () => {
      showAlert('');
      loadOrders(false);
    });

    el.logoutBtn.addEventListener('click', async () => {
      showAlert('');
      try {
        await apiFetch('/api/admin/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
      } catch {
        // Ignore network errors on sign out
      }
      showLogin('');
    });

    el.loginForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      showAlert('');

      if (!state.configured) {
        const msg =
          state.configIssue === 'password_too_short'
            ? 'ADMIN_PASSWORD on this server is shorter than 8 characters. Update ADMIN_PASSWORD to 8+ characters in .env or Render Environment and redeploy.'
            : 'ADMIN_PASSWORD is not set on this server yet. Add ADMIN_PASSWORD (8+ characters) in .env or Render Environment and redeploy.';
        showAlert(msg, 'error');
        return;
      }

      const password = el.adminPasswordInput.value;
      const email = el.adminEmailInput.value.trim();

      if (state.requiresEmail && !email) {
        showAlert('Please enter your admin email (majiyuvaraj@gmail.com).', 'error');
        el.adminEmailInput.focus();
        return;
      }
      if (!password) {
        showAlert('Please enter your admin password.', 'error');
        el.adminPasswordInput.focus();
        return;
      }

      el.loginBtn.disabled = true;
      el.loginBtn.textContent = 'Signing in...';
      try {
        await apiFetch('/api/admin/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email,
            password,
            rememberMe: Boolean(el.rememberMeInput.checked),
          }),
        });
        el.adminPasswordInput.value = '';
        await loadOrders(false);
      } catch (err) {
        showAlert(err.message, 'error');
      } finally {
        el.loginBtn.disabled = false;
        el.loginBtn.textContent = 'Open Admin Dashboard';
      }
    });

    try {
      const session = await apiFetch('/api/admin/session');
      state.configured = Boolean(session.configured);
      state.configIssue = session.configIssue || null;
      state.requiresEmail = Boolean(session.requiresEmail);
      el.adminEmailField.classList.toggle('hidden', !state.requiresEmail);

      if (session.usesApiKeyFallback) {
        el.adminPasswordLabel.textContent = 'Admin Passphrase / Legacy Key';
        el.adminPasswordInput.placeholder = 'Enter ADMIN_API_KEY (or switch to ADMIN_PASSWORD in .env)';
      }

      if (!state.configured) {
        const setupMsg =
          state.configIssue === 'password_too_short'
            ? 'ADMIN_PASSWORD on this server is under 8 characters. Update ADMIN_PASSWORD (8+ chars) in .env or Render Environment, then restart/redeploy.'
            : 'Admin login is not configured on this server yet. Add ADMIN_PASSWORD (8+ chars) in .env or Render Dashboard -> Environment, then restart/redeploy.';
        el.loginBtn.disabled = false;
        showLogin(setupMsg);
        return;
      }

      el.loginBtn.disabled = false;
      if (session.authenticated) {
        await loadOrders(false);
      } else {
        showLogin('');
      }
    } catch (err) {
      el.loginBtn.disabled = false;
      showLogin(err.message || 'Unable to verify admin session.');
    }
  }

  init();
})();
