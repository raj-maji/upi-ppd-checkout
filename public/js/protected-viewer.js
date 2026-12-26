'use strict';

/**
 * View-only protected document reader with canvas rendering, dynamic buyer
 * watermarks baked into canvas pixels, and browser-level anti-download,
 * anti-print, and anti-capture shields.
 *
 * Note: Web browsers cannot 100% prevent OS-level screenshots, hardware screen
 * recording, or external camera photos. These layers deter casual capture and
 * embed forensic order watermarks for accountability.
 */
(function () {
  const PAGE_W = 794; // A4 logical width @ 96 DPI
  const PAGE_H = 1123; // A4 logical height @ 96 DPI
  const MARGIN_X = 58;
  const CONTENT_W = PAGE_W - MARGIN_X * 2;
  const WATERMARK_INTERVAL_MS = 4000;
  const WM_POS_COUNT = 6;

  function drawWrappedText(ctx, text, x, y, maxWidth, lineHeight) {
    const words = String(text || '').split(/\s+/).filter(Boolean);
    let line = '';
    let cursorY = y;

    for (let i = 0; i < words.length; i += 1) {
      const testLine = line ? `${line} ${words[i]}` : words[i];
      if (ctx.measureText(testLine).width > maxWidth && line) {
        ctx.fillText(line, x, cursorY);
        line = words[i];
        cursorY += lineHeight;
      } else {
        line = testLine;
      }
    }
    if (line) {
      ctx.fillText(line, x, cursorY);
      cursorY += lineHeight;
    }
    return cursorY;
  }

  function paintForensicWatermark(ctx, width, height, watermarkLines) {
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate((-28 * Math.PI) / 180);

    const stepX = 360;
    const stepY = 175;
    const primary = watermarkLines[0] || 'PROTECTED VIEW';
    const secondary = watermarkLines[1] || 'DO NOT DOWNLOAD OR RECORD';

    ctx.textAlign = 'center';
    for (let row = -5; row <= 5; row += 1) {
      for (let col = -3; col <= 3; col += 1) {
        const x = col * stepX + (row % 2 === 0 ? 0 : stepX / 2);
        const y = row * stepY;
        ctx.font = '700 13px Inter, "Segoe UI", Arial, sans-serif';
        ctx.fillStyle = 'rgba(15, 23, 42, 0.085)';
        ctx.fillText(primary, x, y);

        ctx.font = '600 11px Inter, "Segoe UI", Arial, sans-serif';
        ctx.fillStyle = 'rgba(190, 18, 60, 0.07)';
        ctx.fillText(secondary, x, y + 17);
      }
    }
    ctx.restore();
  }

  function drawSectionHeader(ctx, title, y) {
    ctx.fillStyle = '#0f172a';
    ctx.font = '700 19px Inter, "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(title, MARGIN_X, y);

    const lineY = y + 8;
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(MARGIN_X, lineY);
    ctx.lineTo(PAGE_W - MARGIN_X, lineY);
    ctx.stroke();

    return lineY + 24;
  }

  function renderResumePageCanvas(pageData, docTitle, watermarkMeta) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(PAGE_W * dpr);
    canvas.height = Math.round(PAGE_H * dpr);
    canvas.className = 'protected-page-canvas';
    canvas.setAttribute('aria-label', `${docTitle} — Page ${pageData.pageNumber}`);
    canvas.setAttribute('draggable', 'false');

    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    // Clean white page background
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, PAGE_W, PAGE_H);

    // Subtle top border bar
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, PAGE_W, 8);

    let y = 56;

    if (pageData.type === 'resume_header') {
      ctx.fillStyle = '#0f172a';
      ctx.font = '800 30px Inter, "Segoe UI", Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(pageData.name || '', PAGE_W / 2, y);
      y += 28;

      const contacts = Array.isArray(pageData.contactItems) ? pageData.contactItems : [];
      ctx.fillStyle = '#334155';
      ctx.font = '500 12.5px Inter, "Segoe UI", Arial, sans-serif';
      const contactLine = contacts.join('   |   ');
      y = drawWrappedText(ctx, contactLine, PAGE_W / 2, y, CONTENT_W, 18);
      y += 6;

      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(MARGIN_X, y);
      ctx.lineTo(PAGE_W - MARGIN_X, y);
      ctx.stroke();
      y += 34;
    } else {
      y = 62;
    }

    const sections = Array.isArray(pageData.sections) ? pageData.sections : [];
    for (const section of sections) {
      if (y > PAGE_H - 90) break;
      y = drawSectionHeader(ctx, section.heading || '', y);

      const items = Array.isArray(section.items) ? section.items : [];
      for (const item of items) {
        if (item.kind === 'paragraph') {
          ctx.fillStyle = '#1e293b';
          ctx.font = '400 14px Inter, "Segoe UI", Arial, sans-serif';
          ctx.textAlign = 'left';
          y = drawWrappedText(ctx, item.text, MARGIN_X + 4, y, CONTENT_W - 8, 22);
          y += 10;
        } else if (item.kind === 'bullet') {
          ctx.fillStyle = '#0f172a';
          ctx.font = '700 13px Inter, "Segoe UI", Arial, sans-serif';
          ctx.textAlign = 'left';
          ctx.fillText('◆', MARGIN_X + 10, y);

          ctx.fillStyle = '#1e293b';
          ctx.font = '400 14px Inter, "Segoe UI", Arial, sans-serif';
          y = drawWrappedText(ctx, item.text, MARGIN_X + 30, y, CONTENT_W - 34, 21);
          y += 4;
        } else if (item.kind === 'entry') {
          ctx.fillStyle = '#0f172a';
          ctx.font = '700 14.5px Inter, "Segoe UI", Arial, sans-serif';
          ctx.textAlign = 'left';
          ctx.fillText('◆', MARGIN_X + 10, y);
          ctx.fillText(item.title || '', MARGIN_X + 30, y);

          if (item.date) {
            ctx.fillStyle = '#334155';
            ctx.font = '600 13.5px Inter, "Segoe UI", Arial, sans-serif';
            ctx.textAlign = 'right';
            ctx.fillText(item.date, PAGE_W - MARGIN_X, y);
          }

          y += 20;
          ctx.textAlign = 'left';
          if (item.subtitle) {
            ctx.fillStyle = '#334155';
            ctx.font = '400 13.5px Inter, "Segoe UI", Arial, sans-serif';
            y = drawWrappedText(ctx, item.subtitle, MARGIN_X + 30, y, CONTENT_W - 34, 19);
          }
          if (item.detail) {
            ctx.fillStyle = '#475569';
            ctx.font = '500 13px Inter, "Segoe UI", Arial, sans-serif';
            y = drawWrappedText(ctx, item.detail, MARGIN_X + 30, y, CONTENT_W - 34, 19);
          }
          y += 10;
        } else if (item.kind === 'project') {
          ctx.fillStyle = '#0f172a';
          ctx.font = '700 15px Inter, "Segoe UI", Arial, sans-serif';
          ctx.textAlign = 'left';
          ctx.fillText('◆', MARGIN_X + 10, y);
          ctx.fillText(item.title || '', MARGIN_X + 30, y);

          if (item.date) {
            ctx.fillStyle = '#0f172a';
            ctx.font = '700 13px Inter, "Segoe UI", Arial, sans-serif';
            ctx.textAlign = 'right';
            ctx.fillText(item.date, PAGE_W - MARGIN_X, y);
          }

          y += 22;
          ctx.fillStyle = '#1e293b';
          ctx.font = '400 13.5px Inter, "Segoe UI", Arial, sans-serif';
          ctx.textAlign = 'left';
          y = drawWrappedText(ctx, item.description || '', MARGIN_X + 30, y, CONTENT_W - 34, 21);
          y += 14;
        }
      }
      y += 14;
    }

    // Subtle footer
    ctx.fillStyle = '#94a3b8';
    ctx.font = '500 11px Inter, "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    const footerText = pageData.footer || `Protected View · Page ${pageData.pageNumber}`;
    ctx.fillText(footerText, PAGE_W / 2, PAGE_H - 28);

    // Bake forensic watermark directly into canvas pixels
    const shortDate = watermarkMeta.verifiedAt
      ? new Date(watermarkMeta.verifiedAt).toLocaleDateString('en-IN')
      : new Date().toLocaleDateString('en-IN');
    paintForensicWatermark(ctx, PAGE_W, PAGE_H, [
      `${watermarkMeta.orderId} · ${watermarkMeta.paymentRef} · ${shortDate}`,
      'VIEW ONLY · NO DOWNLOAD, SCREENSHOT OR RECORDING',
    ]);

    return canvas;
  }

  class ProtectedViewer {
    constructor(opts) {
      this.container = opts.container;
      this.pagesHost = opts.pagesHost;
      this.shield = opts.shield;
      this.shieldTitle = opts.shieldTitle;
      this.shieldMessage = opts.shieldMessage;
      this.resumeBtn = opts.resumeBtn;
      this.floatingWm = opts.floatingWm;
      this.modeBadge = opts.modeBadge;

      this.active = false;
      this.stickyCaptureShield = false;
      this.wmTimer = null;
      this.wmPos = 0;
      this.fallbackIframe = null;
      this.boundHandlers = {};

      this._blockGetDisplayMedia();
      this._bindEvents();
    }

    _blockGetDisplayMedia() {
      try {
        if (navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function') {
          Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
            configurable: true,
            value: function () {
              return Promise.reject(
                new DOMException('Screen capture is disabled for this protected document.', 'NotAllowedError')
              );
            },
          });
        }
      } catch {
        // Browser may freeze navigator.mediaDevices; safe to ignore
      }
    }

    _showShield(title, message, sticky) {
      if (!this.active) return;
      if (sticky) this.stickyCaptureShield = true;
      this.shieldTitle.textContent = title;
      this.shieldMessage.textContent = message;
      this.shield.classList.remove('hidden');
      this.pagesHost.classList.add('viewer-obscured');
      if (this.floatingWm) this.floatingWm.classList.add('hidden');
    }

    _hideShield(force) {
      if (this.stickyCaptureShield && !force) return;
      this.stickyCaptureShield = false;
      this.shield.classList.add('hidden');
      this.pagesHost.classList.remove('viewer-obscured');
      if (this.active && this.floatingWm && this.floatingWm.textContent) {
        this.floatingWm.classList.remove('hidden');
      }
    }

    _tryClearClipboard() {
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard.writeText('').catch(() => {});
        }
      } catch {
        // Clipboard access may require active focus
      }
    }

    _startFloatingWatermark(label) {
      this._stopFloatingWatermark();
      if (!this.floatingWm) return;
      this.floatingWm.textContent = label;
      this.floatingWm.className = 'floating-watermark wm-pos-0';
      this.wmPos = 0;
      this.wmTimer = setInterval(() => {
        this.wmPos = (this.wmPos + 1) % WM_POS_COUNT;
        this.floatingWm.className = `floating-watermark wm-pos-${this.wmPos}`;
      }, WATERMARK_INTERVAL_MS);
    }

    _stopFloatingWatermark() {
      if (this.wmTimer !== null) {
        clearInterval(this.wmTimer);
        this.wmTimer = null;
      }
      if (this.floatingWm) {
        this.floatingWm.className = 'floating-watermark hidden';
        this.floatingWm.textContent = '';
      }
    }

    _bindEvents() {
      const stopEvt = (e) => {
        if (!this.active) return;
        e.preventDefault();
        e.stopPropagation();
      };

      const onKey = (e) => {
        if (!this.active) return;
        const key = String(e.key || '');
        const lower = key.toLowerCase();
        const mod = e.ctrlKey || e.metaKey;

        if (key === 'PrintScreen' || e.keyCode === 44) {
          e.preventDefault();
          this._tryClearClipboard();
          this._showShield(
            'Screenshot Attempt Detected',
            'Screenshots and screen recording are restricted for this paid document. Click Resume Viewing to continue.',
            true
          );
          return;
        }

        const blockedCombo =
          key === 'F12' ||
          (mod && ['s', 'p', 'c', 'x', 'a', 'u'].includes(lower)) ||
          (mod && e.shiftKey && ['i', 'j', 'c', 's'].includes(lower));

        if (blockedCombo) {
          e.preventDefault();
          e.stopPropagation();
          if (mod && lower === 'p') {
            this._showShield(
              'Printing Disabled',
              'Printing or saving this document as PDF is disabled. Click Resume Viewing to continue.',
              true
            );
          } else if (mod && lower === 's') {
            this._showShield(
              'Download Disabled',
              'This PPD document is strictly view-only and cannot be saved offline.',
              false
            );
            setTimeout(() => this._hideShield(false), 1800);
          }
        }
      };

      const onBlur = () => {
        if (!this.active) return;
        // Clicking inside an inline fallback iframe triggers window.blur — don't falsely lock it out
        if (this.fallbackIframe && document.activeElement === this.fallbackIframe) return;
        this._showShield(
          'View Paused for Security',
          'Content is hidden while this window is unfocused to deter screen capture and recording.',
          false
        );
      };

      const onFocus = () => {
        if (!this.active) return;
        this._hideShield(false);
      };

      const onVisibility = () => {
        if (!this.active) return;
        if (document.hidden) {
          this._showShield(
            'View Paused for Security',
            'Content is hidden while this tab is in the background.',
            false
          );
        } else {
          this._hideShield(false);
        }
      };

      const onBeforePrint = () => {
        if (!this.active) return;
        this._showShield(
          'Printing Disabled',
          'Printing and Save-as-PDF are disabled for this protected document.',
          true
        );
      };

      this.boundHandlers = {
        stopEvt,
        onKey,
        onBlur,
        onFocus,
        onVisibility,
        onBeforePrint,
      };

      this.container.addEventListener('contextmenu', stopEvt);
      this.container.addEventListener('dragstart', stopEvt);
      this.container.addEventListener('selectstart', stopEvt);
      this.container.addEventListener('copy', stopEvt);
      this.container.addEventListener('cut', stopEvt);

      window.addEventListener('keydown', onKey, true);
      window.addEventListener('keyup', onKey, true);
      window.addEventListener('blur', onBlur);
      window.addEventListener('focus', onFocus);
      document.addEventListener('visibilitychange', onVisibility);
      window.addEventListener('beforeprint', onBeforePrint);

      this.resumeBtn.addEventListener('click', () => this._hideShield(true));
    }

    async open(accessToken, inlineFallbackUrl) {
      this.clear();
      this.active = true;
      this.stickyCaptureShield = false;
      this._hideShield(true);

      const loading = document.createElement('div');
      loading.className = 'viewer-loading';
      loading.textContent = 'Preparing protected view-only document...';
      this.pagesHost.appendChild(loading);

      const infoRes = await fetch('/api/content/info', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!infoRes.ok) {
        let msg = 'Unable to open protected document.';
        try {
          const d = await infoRes.json();
          if (d && d.error) msg = d.error;
        } catch {
          // Ignore
        }
        throw new Error(msg);
      }
      const info = await infoRes.json();
      this.pagesHost.textContent = '';

      if (info.mode === 'pdf_canvas' && info.pdfJsUrl && info.pdfWorkerUrl) {
        await this._renderPdfWithPdfJs(accessToken, info);
      } else if (info.mode === 'doc_canvas') {
        await this._renderStructuredDoc(accessToken, info);
      } else {
        this._renderInlinePdfFallback(inlineFallbackUrl, info);
      }

      this._startFloatingWatermark(`${info.orderId} · ${info.paymentRef} · View Only`);
    }

    async _renderStructuredDoc(accessToken, info) {
      const res = await fetch(info.documentUrl || '/api/content/document', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) throw new Error('Unable to load protected document pages.');
      const payload = await res.json();
      const doc = payload.document || {};
      const watermark = payload.watermark || {
        orderId: info.orderId,
        paymentRef: info.paymentRef,
        verifiedAt: info.verifiedAt,
      };

      const pages = Array.isArray(doc.pages) ? doc.pages : [];
      for (const page of pages) {
        const frame = document.createElement('div');
        frame.className = 'protected-page-frame';
        const canvas = renderResumePageCanvas(page, doc.title || 'Protected Document', watermark);
        frame.appendChild(canvas);
        this.pagesHost.appendChild(frame);
      }

      if (this.modeBadge) {
        this.modeBadge.textContent = `View-Only Canvas · ${pages.length} ${pages.length === 1 ? 'Page' : 'Pages'} · Watermarked`;
      }
    }

    async _renderPdfWithPdfJs(accessToken, info) {
      const pdfjsLib = await import(info.pdfJsUrl);
      pdfjsLib.GlobalWorkerOptions.workerSrc = info.pdfWorkerUrl;

      const pdfRes = await fetch(info.pdfStreamUrl || '/api/content', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!pdfRes.ok) throw new Error('Unable to stream protected PDF.');
      const bytes = await pdfRes.arrayBuffer();

      const pdf = await pdfjsLib.getDocument({ data: bytes }).promise;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const shortDate = info.verifiedAt
        ? new Date(info.verifiedAt).toLocaleDateString('en-IN')
        : new Date().toLocaleDateString('en-IN');

      for (let pageNum = 1; pageNum <= pdf.numPages; pageNum += 1) {
        const page = await pdf.getPage(pageNum);
        const baseViewport = page.getViewport({ scale: 1 });
        const targetScale = (PAGE_W / baseViewport.width) * dpr;
        const viewport = page.getViewport({ scale: targetScale });

        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.className = 'protected-page-canvas';
        canvas.setAttribute('aria-label', `Protected PDF — Page ${pageNum}`);
        canvas.setAttribute('draggable', 'false');

        const ctx = canvas.getContext('2d');
        await page.render({ canvasContext: ctx, viewport }).promise;

        ctx.save();
        ctx.scale(dpr, dpr);
        const logicalW = canvas.width / dpr;
        const logicalH = canvas.height / dpr;
        paintForensicWatermark(ctx, logicalW, logicalH, [
          `${info.orderId} · ${info.paymentRef} · ${shortDate}`,
          'VIEW ONLY · NO DOWNLOAD, SCREENSHOT OR RECORDING',
        ]);
        ctx.restore();

        const frame = document.createElement('div');
        frame.className = 'protected-page-frame';
        frame.appendChild(canvas);
        this.pagesHost.appendChild(frame);
      }

      if (this.modeBadge) {
        this.modeBadge.textContent = `Locked PDF Canvas · ${pdf.numPages} ${pdf.numPages === 1 ? 'Page' : 'Pages'} · Watermarked`;
      }
    }

    _renderInlinePdfFallback(inlineFallbackUrl, info) {
      const iframe = document.createElement('iframe');
      iframe.className = 'viewer-frame';
      iframe.setAttribute('title', 'Protected Document Preview');
      iframe.src = inlineFallbackUrl;
      this.fallbackIframe = iframe;
      this.pagesHost.appendChild(iframe);

      if (this.modeBadge) {
        this.modeBadge.textContent = info.hasPdfFile
          ? 'Inline PDF (install pdfjs-dist for locked canvas mode)'
          : 'Sample Protected PDF';
      }
    }

    clear() {
      this.active = false;
      this.stickyCaptureShield = false;
      this.fallbackIframe = null;
      this._stopFloatingWatermark();
      this.pagesHost.classList.remove('viewer-obscured');
      this.shield.classList.add('hidden');
      this.pagesHost.textContent = '';
    }
  }

  window.ProtectedViewer = ProtectedViewer;
})();
