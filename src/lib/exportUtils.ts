import type {
  AuditLogEntry,
  BusinessRecord,
  BusinessStatus,
  CallSession,
  CallSummary,
  DocumentTemplate,
  UserProfile,
} from '../types';
import { formatCurrency, formatDateTime, getCallPartnerName } from './format';

function csvEscape(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const str = typeof value !== 'number' && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function exportRecordsToCsv(
  records: BusinessRecord[],
  calls: CallSession[],
  filename = `vyaparvoice-records-${new Date().toISOString().slice(0, 10)}.csv`,
  currentUserId?: string
) {
  const callById = new Map(calls.map((c) => [c.id, c]));
  const headers = [
    'Record ID',
    'Type',
    'Title',
    'Product Name',
    'Specifications',
    'Quantity',
    'Unit',
    'Unit Price',
    'Currency',
    'Total Amount',
    'Delivery Date',
    'Payment Terms',
    'Business Status',
    'Approval Status',
    'Counterparty',
    'Business',
    'Created At',
  ];

  const rows = records.map((r) => {
    const call = callById.get(r.call_id);
    const partnerName = call ? getCallPartnerName(call, currentUserId) : '';
    return [
      r.id,
      r.record_type,
      r.title,
      r.product_name,
      r.product_specifications,
      r.quantity ?? '',
      r.unit,
      r.unit_price ?? '',
      r.currency,
      r.total_amount ?? '',
      r.delivery_date,
      r.payment_terms,
      r.business_status,
      r.approval_status,
      partnerName,
      call?.contact_business ?? '',
      r.created_at,
    ]
      .map(csvEscape)
      .join(',');
  });

  const csvContent = `\uFEFF${headers.map(csvEscape).join(',')}\r\n${rows.join('\r\n')}`;
  triggerDownload(new Blob([csvContent], { type: 'text/csv;charset=utf-8;' }), filename);
}

export function exportAuditLogsToCsv(
  logs: AuditLogEntry[],
  filename = `vyaparvoice-audit-log-${new Date().toISOString().slice(0, 10)}.csv`
) {
  const headers = ['Timestamp', 'Actor', 'Role', 'Action', 'Resource Type', 'Resource ID', 'Details'];
  const rows = logs.map((l) =>
    [l.timestamp, l.actor_name, l.actor_role, l.action, l.resource_type, l.resource_id, l.details]
      .map(csvEscape)
      .join(',')
  );
  const csvContent = `\uFEFF${headers.map(csvEscape).join(',')}\r\n${rows.join('\r\n')}`;
  triggerDownload(new Blob([csvContent], { type: 'text/csv;charset=utf-8;' }), filename);
}

export function downloadSampleRecordsCsv() {
  const sample = [
    'record_type,product_name,product_specifications,quantity,unit,unit_price,currency,delivery_date,payment_terms,business_status',
    'Order,1121 Steam Basmati Rice,50 kg PP bags,200,bags,4500,INR,2026-12-05,15 days credit,Ordered',
    'Quote,Aged Ponni Boiled Rice,25 kg retail packs,3000,kg,58,INR,2026-12-10,30 days credit,Proposed',
  ].join('\r\n');
  triggerDownload(new Blob([`\uFEFF${sample}`], { type: 'text/csv;charset=utf-8;' }), 'vyaparvoice-import-sample.csv');
}

function parseCsvLines(text: string): string[][] {
  const cleaned = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && cleaned[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) {
      rows.push(row);
    }
  }
  return rows;
}

export interface ParsedCsvImportRow {
  record_type: 'Order' | 'Quote' | 'Agreement' | 'Inquiry';
  title: string;
  product_name: string;
  product_specifications: string;
  quantity: number | null;
  unit: string;
  unit_price: number | null;
  currency: string;
  total_amount: number | null;
  delivery_date: string;
  payment_terms: string;
  business_status: BusinessStatus;
}

export function parseCsvRecords(csvText: string): ParsedCsvImportRow[] {
  const matrix = parseCsvLines(csvText);
  if (matrix.length < 2) return [];

  const headerMap = matrix[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, '_'));
  const colIndex = (aliases: string[]) =>
    headerMap.findIndex((h) => aliases.some((a) => h === a || h.includes(a)));

  const idxType = colIndex(['record_type', 'type']);
  const idxTitle = colIndex(['title']);
  const idxProduct = colIndex(['product_name', 'product', 'item']);
  const idxSpecs = colIndex(['product_specifications', 'specifications', 'specs']);
  const idxQty = colIndex(['quantity', 'qty']);
  const idxUnit = colIndex(['unit']);
  const idxPrice = colIndex(['unit_price', 'rate', 'price']);
  const idxCurrency = colIndex(['currency']);
  const idxTotal = colIndex(['total_amount', 'amount', 'total']);
  const idxDelivery = colIndex(['delivery_date', 'delivery']);
  const idxPayment = colIndex(['payment_terms', 'payment']);
  const idxStatus = colIndex(['business_status', 'status']);

  const toNum = (raw?: string): number | null => {
    if (!raw) return null;
    const cleaned = raw.replace(/[₹,\s]/g, '');
    if (!cleaned) return null;
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
  };

  const results: ParsedCsvImportRow[] = [];
  for (let i = 1; i < matrix.length; i++) {
    const r = matrix[i];
    const product = idxProduct >= 0 ? r[idxProduct] ?? '' : r[0] ?? '';
    const title = (idxTitle >= 0 ? r[idxTitle] : '') || product;
    if (!product && !title) continue;

    const quantity = idxQty >= 0 ? toNum(r[idxQty]) : null;
    const unitPrice = idxPrice >= 0 ? toNum(r[idxPrice]) : null;
    const explicitTotal = idxTotal >= 0 ? toNum(r[idxTotal]) : null;
    const totalAmount =
      explicitTotal !== null
        ? explicitTotal
        : quantity !== null && unitPrice !== null
          ? Math.round(quantity * unitPrice * 100) / 100
          : null;

    const rawType = idxType >= 0 ? (r[idxType] ?? '').toLowerCase() : 'order';
    const record_type: ParsedCsvImportRow['record_type'] = rawType.includes('quote')
      ? 'Quote'
      : rawType.includes('agree')
        ? 'Agreement'
        : rawType.includes('inq')
          ? 'Inquiry'
          : 'Order';

    const rawStatus = idxStatus >= 0 ? (r[idxStatus] ?? '').toLowerCase() : 'ordered';
    const business_status: BusinessStatus = rawStatus.includes('deliv')
      ? 'Delivered'
      : rawStatus.includes('agree')
        ? 'Agreed'
        : rawStatus.includes('neg')
          ? 'Negotiating'
          : rawStatus.includes('prop')
            ? 'Proposed'
            : rawStatus.includes('cancel')
              ? 'Cancelled'
              : rawStatus.includes('disc')
                ? 'Discussed'
                : 'Ordered';

    results.push({
      record_type,
      title: title || product,
      product_name: product || title,
      product_specifications: idxSpecs >= 0 ? r[idxSpecs] ?? '' : '',
      quantity,
      unit: (idxUnit >= 0 ? r[idxUnit] : '') || 'kg',
      unit_price: unitPrice,
      currency: (idxCurrency >= 0 ? r[idxCurrency] : '') || 'INR',
      total_amount: totalAmount,
      delivery_date: idxDelivery >= 0 ? r[idxDelivery] ?? '' : '',
      payment_terms: idxPayment >= 0 ? r[idxPayment] ?? '' : '',
      business_status,
    });
  }
  return results;
}

/**
 * Renders a crisp A4 PDF document via HTML Canvas -> JPEG -> PDF 1.4 binary wrapper.
 * Using Canvas ensures Tamil, Hindi, and INR (₹) glyphs render cleanly with zero font-encoding gaps.
 */
function buildPdfFromJpegPages(pages: Array<{ bytes: Uint8Array; width: number; height: number }>): Blob {
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let cursor = 0;

  const pushStr = (s: string) => {
    const encoded = new TextEncoder().encode(s);
    chunks.push(encoded);
    cursor += encoded.length;
  };

  const pushBytes = (b: Uint8Array) => {
    chunks.push(b);
    cursor += b.length;
  };

  const beginObj = (id: number) => {
    offsets[id] = cursor;
    pushStr(`${id} 0 obj\n`);
  };

  const endObj = () => {
    pushStr('\nendobj\n');
  };

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  // Object 1: Catalog, Object 2: Pages
  beginObj(1);
  pushStr('<< /Type /Catalog /Pages 2 0 R >>');
  endObj();

  const pageIds: number[] = [];
  let nextId = 3;
  const pageObjects: Array<{ pageId: number; contentId: number; imgId: number; jpeg: Uint8Array; w: number; h: number }> = [];

  for (const page of pages) {
    const pageId = nextId++;
    const contentId = nextId++;
    const imgId = nextId++;
    pageIds.push(pageId);
    pageObjects.push({ pageId, contentId, imgId, jpeg: page.bytes, w: page.width, h: page.height });
  }

  beginObj(2);
  pushStr(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
  endObj();

  const pdfW = 595.28;
  const pdfH = 841.89;

  for (const p of pageObjects) {
    beginObj(p.pageId);
    pushStr(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pdfW} ${pdfH}] /Resources << /XObject << /Im0 ${p.imgId} 0 R >> >> /Contents ${p.contentId} 0 R >>`
    );
    endObj();

    const streamCmd = `q\n${pdfW} 0 0 ${pdfH} 0 0 cm\n/Im0 Do\nQ\n`;
    beginObj(p.contentId);
    pushStr(`<< /Length ${streamCmd.length} >>\nstream\n${streamCmd}endstream`);
    endObj();

    beginObj(p.imgId);
    pushStr(
      `<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`
    );
    pushBytes(p.jpeg);
    pushStr('\nendstream');
    endObj();
  }

  const xrefOffset = cursor;
  const totalObjs = nextId;
  pushStr(`xref\n0 ${totalObjs}\n0000000000 65535 f \n`);
  for (let id = 1; id < totalObjs; id++) {
    const off = offsets[id] ?? 0;
    pushStr(`${String(off).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);

  const merged = new Uint8Array(cursor);
  let writePos = 0;
  for (const c of chunks) {
    merged.set(c, writePos);
    writePos += c.length;
  }
  return new Blob([merged], { type: 'application/pdf' });
}

function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (ctx.measureText(next).width > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export async function exportDocumentToPdf(options: {
  title: string;
  subtitle?: string;
  template?: DocumentTemplate | null;
  call?: CallSession | null;
  records: BusinessRecord[];
  summary?: CallSummary | null;
  user?: UserProfile | null;
  filename?: string;
}) {
  const W = 1240;
  const H = 1754;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const accent = options.template?.accent_color || '#0D9488';
  const margin = 80;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);

  // Header Accent Bar
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, W, 18);

  // Company Header
  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 34px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(
    options.template?.company_header || options.user?.business_name || 'VyaparVoice Trade Document',
    margin,
    92
  );

  ctx.fillStyle = '#475569';
  ctx.font = '20px "DM Sans", sans-serif';
  let y = 128;
  if (options.template?.tax_id_gst) {
    ctx.fillText(`GSTIN: ${options.template.tax_id_gst}`, margin, y);
    y += 28;
  }
  if (options.template?.billing_address) {
    ctx.fillText(options.template.billing_address, margin, y);
    y += 28;
  }

  // Doc Type Badge on Right
  const badgeText = options.template?.doc_type?.toUpperCase() || options.title.toUpperCase();
  ctx.fillStyle = accent;
  ctx.font = 'bold 26px "Plus Jakarta Sans", sans-serif';
  const badgeW = ctx.measureText(badgeText).width;
  ctx.fillText(badgeText, W - margin - badgeW, 92);

  ctx.fillStyle = '#64748B';
  ctx.font = '18px "JetBrains Mono", monospace';
  const dateStr = `Date: ${formatDateTime(options.call?.started_at || new Date().toISOString())}`;
  ctx.fillText(dateStr, W - margin - ctx.measureText(dateStr).width, 126);
  const refNumber = options.records[0]?.reference_number;
  if (options.call?.room_code) {
    const refStr = `Ref: #${options.call.room_code}`;
    ctx.fillText(refStr, W - margin - ctx.measureText(refStr).width, 154);
  } else if (refNumber) {
    const refStr = `PNR/Ref: ${refNumber}`;
    ctx.fillText(refStr, W - margin - ctx.measureText(refStr).width, 154);
  }

  y = Math.max(y + 24, 210);
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(margin, y);
  ctx.lineTo(W - margin, y);
  ctx.stroke();
  y += 38;

  // Counterparty & Document Title
  ctx.fillStyle = '#0F172A';
  ctx.font = 'bold 24px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(options.title, margin, y);
  y += 32;

  if (options.call) {
    const partyLabel = getCallPartnerName(options.call, options.user?.id);
    const showBusiness =
      options.call.contact_business &&
      (!options.user?.id || !options.call.caller_id || options.call.caller_id === options.user.id);
    ctx.fillStyle = '#334155';
    ctx.font = '20px "DM Sans", sans-serif';
    ctx.fillText(
      `Party: ${partyLabel}${showBusiness ? ` (${options.call.contact_business})` : ''}`,
      margin,
      y
    );
    y += 30;
  } else if (options.subtitle) {
    ctx.fillStyle = '#475569';
    ctx.font = '20px "DM Sans", sans-serif';
    ctx.fillText(options.subtitle, margin, y);
    y += 30;
  }

  if (refNumber && options.call?.room_code) {
    ctx.fillStyle = '#0F766E';
    ctx.font = 'bold 18px "JetBrains Mono", monospace';
    ctx.fillText(`PNR / Reference #: ${refNumber}`, margin, y);
    y += 28;
  }

  y += 20;

  // Table Header
  ctx.fillStyle = '#F1F5F9';
  ctx.fillRect(margin, y, W - margin * 2, 48);
  ctx.fillStyle = '#334155';
  ctx.font = 'bold 18px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('#', margin + 16, y + 31);
  ctx.fillText('ITEM / DESCRIPTION', margin + 64, y + 31);
  ctx.fillText('QTY', margin + 620, y + 31);
  ctx.fillText('RATE', margin + 780, y + 31);
  ctx.fillText('AMOUNT', margin + 940, y + 31);
  y += 58;

  let subtotal = 0;
  let hasPriced = false;
  const currency = options.records[0]?.currency || 'INR';

  ctx.font = '20px "DM Sans", sans-serif';
  options.records.slice(0, 14).forEach((rec, idx) => {
    const lineTotal =
      typeof rec.quantity === 'number' && typeof rec.unit_price === 'number'
        ? Math.round(rec.quantity * rec.unit_price * 100) / 100
        : rec.total_amount;
    if (typeof lineTotal === 'number') {
      subtotal += lineTotal;
      hasPriced = true;
    }

    ctx.fillStyle = '#64748B';
    ctx.fillText(String(idx + 1), margin + 16, y + 24);

    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 20px "DM Sans", sans-serif';
    ctx.fillText((rec.product_name || rec.title).slice(0, 42), margin + 64, y + 24);

    ctx.font = '17px "DM Sans", sans-serif';
    ctx.fillStyle = '#64748B';
    if (rec.product_specifications) {
      ctx.fillText(rec.product_specifications.slice(0, 52), margin + 64, y + 48);
    }

    ctx.font = '19px "JetBrains Mono", monospace';
    ctx.fillStyle = '#1E293B';
    ctx.fillText(
      rec.quantity !== null ? `${rec.quantity} ${rec.unit}`.trim() : '—',
      margin + 620,
      y + 24
    );
    ctx.fillText(
      rec.unit_price !== null ? formatCurrency(rec.unit_price, rec.currency) : '—',
      margin + 780,
      y + 24
    );
    ctx.font = 'bold 19px "JetBrains Mono", monospace';
    ctx.fillText(
      lineTotal !== null ? formatCurrency(lineTotal, rec.currency) : '—',
      margin + 940,
      y + 24
    );

    y += rec.product_specifications ? 72 : 52;
    ctx.strokeStyle = '#F1F5F9';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(margin, y - 8);
    ctx.lineTo(W - margin, y - 8);
    ctx.stroke();
  });

  // Totals Box
  y += 24;
  const taxPct = options.template?.show_tax_column ? options.template.tax_rate_percent : 0;
  const taxAmt = hasPriced && taxPct > 0 ? Math.round(subtotal * (taxPct / 100) * 100) / 100 : 0;
  const grandTotal = hasPriced ? Math.round((subtotal + taxAmt) * 100) / 100 : null;

  ctx.fillStyle = '#ECFDF5';
  ctx.fillRect(W - margin - 460, y, 460, taxPct > 0 ? 132 : 84);
  ctx.strokeStyle = '#A7F3D0';
  ctx.strokeRect(W - margin - 460, y, 460, taxPct > 0 ? 132 : 84);

  let boxY = y + 34;
  if (taxPct > 0) {
    ctx.fillStyle = '#065F46';
    ctx.font = '19px "DM Sans", sans-serif';
    ctx.fillText('Subtotal:', W - margin - 436, boxY);
    ctx.fillText(hasPriced ? formatCurrency(subtotal, currency) : '—', W - margin - 180, boxY);
    boxY += 30;
    ctx.fillText(`GST (${taxPct}%):`, W - margin - 436, boxY);
    ctx.fillText(hasPriced ? formatCurrency(taxAmt, currency) : '—', W - margin - 180, boxY);
    boxY += 36;
  }

  ctx.fillStyle = '#064E3B';
  ctx.font = 'bold 24px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('Grand Total:', W - margin - 436, boxY);
  ctx.fillText(
    grandTotal !== null ? formatCurrency(grandTotal, currency) : 'Pending',
    W - margin - 190,
    boxY
  );

  y += (taxPct > 0 ? 152 : 104) + 20;

  if (options.summary?.summary_text) {
    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 20px "Plus Jakarta Sans", sans-serif';
    ctx.fillText('Call Discussion Summary', margin, y);
    y += 28;
    ctx.fillStyle = '#334155';
    ctx.font = '19px "DM Sans", sans-serif';
    const lines = wrapCanvasText(ctx, options.summary.summary_text, W - margin * 2).slice(0, 7);
    for (const line of lines) {
      ctx.fillText(line, margin, y);
      y += 28;
    }
    y += 16;
  }

  // Footer Terms
  const footerY = H - 150;
  ctx.strokeStyle = '#E2E8F0';
  ctx.beginPath();
  ctx.moveTo(margin, footerY);
  ctx.lineTo(W - margin, footerY);
  ctx.stroke();

  ctx.fillStyle = '#475569';
  ctx.font = '17px "DM Sans", sans-serif';
  if (options.template?.terms_and_conditions) {
    ctx.fillText(`Terms: ${options.template.terms_and_conditions}`, margin, footerY + 32);
  }
  if (options.template?.footer_notes) {
    ctx.fillText(options.template.footer_notes, margin, footerY + 60);
  }
  ctx.fillStyle = '#94A3B8';
  ctx.font = '15px "DM Sans", sans-serif';
  ctx.fillText('Generated by VyaparVoice · Human-reviewed trade record', margin, H - 48);

  const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
  const base64 = dataUrl.split(',')[1] ?? '';
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }

  const pdfBlob = buildPdfFromJpegPages([{ bytes, width: W, height: H }]);
  const safeName =
    options.filename || `vyaparvoice-${options.call?.room_code || 'records'}-${new Date().toISOString().slice(0, 10)}.pdf`;
  triggerDownload(pdfBlob, safeName);
}
