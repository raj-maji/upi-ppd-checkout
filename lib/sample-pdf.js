'use strict';

function escapePdfText(value) {
  return String(value || '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

/**
 * Generates a valid single-page PDF 1.4 buffer in pure Node.js so the checkout
 * unlock/preview flow works end-to-end before the owner places their real file
 * at private/content.pdf.
 */
function buildSamplePdf({ orderId, productName, merchantName, verifiedAt, paymentRef }) {
  const safeOrderId = escapePdfText(orderId);
  const safeProduct = escapePdfText(productName);
  const safeMerchant = escapePdfText(merchantName);
  const safeDate = escapePdfText(verifiedAt || new Date().toISOString());
  const safeRef = escapePdfText(paymentRef || 'Verified');

  const lines = [
    '0.06 0.09 0.16 rg',
    '0 742 612 100 re f',
    '1 1 1 rg',
    'BT /F2 22 Tf 48 790 Td (PPD Access Unlocked) Tj ET',
    '0.78 0.85 0.96 rg',
    `BT /F1 11 Tf 48 766 Td (${safeProduct}) Tj ET`,

    '0.02 0.59 0.41 rg',
    '48 674 176 28 re f',
    '1 1 1 rg',
    'BT /F2 11 Tf 62 684 Td (PAYMENT VERIFIED) Tj ET',

    '0.06 0.09 0.16 rg',
    'BT /F2 14 Tf 48 632 Td (Receipt Details) Tj ET',
    '0.89 0.91 0.94 RG 1 w 48 622 m 564 622 l S',

    '0.28 0.33 0.41 rg',
    'BT /F1 11 Tf 48 594 Td (Order ID:) Tj ET',
    '0.06 0.09 0.16 rg',
    `BT /F2 11 Tf 170 594 Td (${safeOrderId}) Tj ET`,

    '0.28 0.33 0.41 rg',
    'BT /F1 11 Tf 48 572 Td (Payment Reference:) Tj ET',
    '0.06 0.09 0.16 rg',
    `BT /F2 11 Tf 170 572 Td (${safeRef}) Tj ET`,

    '0.28 0.33 0.41 rg',
    'BT /F1 11 Tf 48 550 Td (Verified At (UTC):) Tj ET',
    '0.06 0.09 0.16 rg',
    `BT /F1 11 Tf 170 550 Td (${safeDate}) Tj ET`,

    '0.28 0.33 0.41 rg',
    'BT /F1 11 Tf 48 528 Td (Seller / Payee:) Tj ET',
    '0.06 0.09 0.16 rg',
    `BT /F1 11 Tf 170 528 Td (${safeMerchant}) Tj ET`,

    '0.95 0.96 0.98 rg',
    '48 390 516 104 re f',
    '0.06 0.09 0.16 rg',
    'BT /F2 12 Tf 64 466 Td (Placeholder Document) Tj ET',
    '0.28 0.33 0.41 rg',
    'BT /F1 10.5 Tf 64 442 Td (This PDF is generated automatically because private/content.pdf is not placed yet.) Tj ET',
    'BT /F1 10.5 Tf 64 422 Td (Copy your real PPD / PDF file to:  private/content.pdf) Tj ET',
    'BT /F1 10.5 Tf 64 402 Td (No server restart is needed - verified buyers will immediately receive your file.) Tj ET',

    '0.45 0.51 0.59 rg',
    'BT /F1 9 Tf 48 54 Td (Protected delivery via signed, short-lived server token.) Tj ET',
  ];

  const streamContent = lines.join('\n') + '\n';
  const streamLen = Buffer.byteLength(streamContent, 'ascii');

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${streamLen} >>\nstream\n${streamContent}endstream\nendobj\n`,
  ];

  const header = '%PDF-1.4\n';
  const chunks = [Buffer.from(header, 'ascii')];
  const offsets = [0];
  let cursor = chunks[0].length;

  for (const obj of objects) {
    offsets.push(cursor);
    const buf = Buffer.from(obj, 'ascii');
    chunks.push(buf);
    cursor += buf.length;
  }

  const xrefOffset = cursor;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i <= objects.length; i += 1) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  const trailer =
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n` +
    `startxref\n${xrefOffset}\n%%EOF\n`;

  chunks.push(Buffer.from(xrefLines.join('') + trailer, 'ascii'));
  return Buffer.concat(chunks);
}

module.exports = { buildSamplePdf };
