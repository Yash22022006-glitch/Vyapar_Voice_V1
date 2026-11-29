import { useEffect, useState, type ChangeEvent } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  BarChart3,
  CalendarClock,
  ChevronRight,
  Download,
  FileDown,
  FileSpreadsheet,
  FileText,
  Mic,
  Package,
  Phone,
  Play,
  ReceiptText,
  Search,
  Upload,
  X,
} from 'lucide-react';
import type {
  BusinessRecord,
  CallSession,
  CallSummary,
  DocumentTemplate,
  TeamMember,
  UserProfile,
  UserRole,
} from '../types';
import {
  formatCurrency,
  formatDateTime,
  formatDuration,
  getCallPartnerName,
  getLanguageLabel,
  hasCallRecording,
} from '../lib/format';
import { importRecordsFs } from '../lib/firestoreStore';
import {
  downloadSampleRecordsCsv,
  exportDocumentToPdf,
  exportRecordsToCsv,
  parseCsvRecords,
  type ParsedCsvImportRow,
} from '../lib/exportUtils';
import { computeTradeAnalytics } from '../lib/analytics';

interface CallsViewProps {
  mode: 'calls' | 'records' | 'analytics';
  initialFilter?: 'all' | 'orders' | 'inquiries' | 'pending' | 'scheduled';
  calls: CallSession[];
  summaries: CallSummary[];
  records: BusinessRecord[];
  templates?: DocumentTemplate[];
  user?: UserProfile | null;
  workspaceId: string;
  actor: TeamMember;
  activeRole?: UserRole;
  onSelectCall: (callId: string) => void;
  onResumeCall: (call: CallSession) => void;
  onStartScheduledCall?: (call: CallSession) => Promise<void>;
  onSwitchMode: (mode: 'calls' | 'records' | 'analytics') => void;
  onWorkspaceRefresh?: () => Promise<void>;
}

export function CallsView({
  mode,
  initialFilter = 'all',
  calls,
  summaries,
  records,
  templates = [],
  user = null,
  workspaceId,
  actor,
  activeRole = 'Owner',
  onSelectCall,
  onResumeCall,
  onStartScheduledCall,
  onSwitchMode,
  onWorkspaceRefresh,
}: CallsViewProps) {
  const [query, setQuery] = useState<string>('');
  const [filter, setFilter] = useState<'all' | 'orders' | 'inquiries' | 'pending' | 'scheduled'>(
    initialFilter
  );

  // CSV Import modal state
  const [showImport, setShowImport] = useState<boolean>(false);
  const [parsedRows, setParsedRows] = useState<ParsedCsvImportRow[]>([]);
  const [importError, setImportError] = useState<string>('');
  const [importing, setImporting] = useState<boolean>(false);
  const [importSuccess, setImportSuccess] = useState<string>('');
  const [exportingPdf, setExportingPdf] = useState<boolean>(false);

  const canImport = activeRole !== 'Viewer';

  useEffect(() => {
    setFilter(initialFilter);
  }, [initialFilter]);

  const summaryByCall = new Map(summaries.map((s) => [s.call_id, s]));
  const callById = new Map(calls.map((c) => [c.id, c]));
  const q = query.trim().toLowerCase();

  const billsByCall = new Map<string, BusinessRecord[]>();
  for (const rec of records) {
    const existing = billsByCall.get(rec.call_id) ?? [];
    existing.push(rec);
    billsByCall.set(rec.call_id, existing);
  }

  const filteredBills = Array.from(billsByCall.entries())
    .map(([callId, items]) => {
      const sourceCall = callById.get(callId);
      const allApproved = items.every((r) => r.approval_status === 'Approved');
      const totalAmount = items.reduce((sum, r) => sum + (r.total_amount ?? 0), 0);
      const hasAnyAmount = items.some((r) => r.total_amount !== null);
      return {
        callId,
        items,
        sourceCall,
        allApproved,
        totalAmount: hasAnyAmount ? totalAmount : null,
        currency: items[0]?.currency || 'INR',
        createdAt: items[0]?.created_at || sourceCall?.started_at || '',
        isImported: callId.startsWith('import-'),
      };
    })
    .filter((bill) => {
      if (filter === 'orders' && !bill.items.some((r) => r.record_type === 'Order')) return false;
      if (
        filter === 'inquiries' &&
        !bill.items.some((r) => r.record_type === 'Inquiry' || r.record_type === 'Quote')
      ) {
        return false;
      }
      if (filter === 'pending' && bill.allApproved) return false;

      if (!q) return true;
      if (bill.sourceCall && getCallPartnerName(bill.sourceCall, user?.id).toLowerCase().includes(q)) return true;
      if (formatDateTime(bill.createdAt).toLowerCase().includes(q)) return true;
      if (String(bill.totalAmount ?? '').includes(q)) return true;
      return bill.items.some(
        (rec) =>
          rec.product_name.toLowerCase().includes(q) ||
          rec.title.toLowerCase().includes(q)
      );
    });

  const filteredCalls = calls.filter((call) => {
    const sum = summaryByCall.get(call.id);
    if (filter === 'pending' && sum?.approval_status === 'Approved') return false;
    if (filter === 'scheduled' && call.call_status !== 'scheduled') return false;
    if (!q) return true;
    return (
      getCallPartnerName(call, user?.id).toLowerCase().includes(q) ||
      call.contact_name.toLowerCase().includes(q) ||
      call.contact_business.toLowerCase().includes(q) ||
      call.contact_phone.toLowerCase().includes(q) ||
      formatDateTime(call.started_at).toLowerCase().includes(q)
    );
  });

  async function handleCsvFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setImportError('');
    setImportSuccess('');
    setParsedRows([]);
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseCsvRecords(text);
      if (parsed.length === 0) {
        setImportError('No valid product rows found. Download the sample CSV for formatting.');
        return;
      }
      setParsedRows(parsed);
    } catch {
      setImportError('Unable to read CSV file.');
    }
  }

  async function handleConfirmImport() {
    if (parsedRows.length === 0 || !user) return;
    setImporting(true);
    setImportError('');
    try {
      const imported = await importRecordsFs(workspaceId, user, actor, parsedRows);
      setImportSuccess(`Imported ${imported} trade record(s).`);
      setParsedRows([]);
      await onWorkspaceRefresh?.();
      window.setTimeout(() => {
        setShowImport(false);
        setImportSuccess('');
      }, 1200);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setImporting(false);
    }
  }

  async function handleExportRecordsPdf() {
    setExportingPdf(true);
    try {
      const defaultTpl = templates.find((t) => t.is_default) ?? templates[0] ?? null;
      await exportDocumentToPdf({
        title: 'VyaparVoice Trade Records Report',
        subtitle: `${records.length} record(s) across ${calls.length} call(s)`,
        template: defaultTpl,
        records,
        user,
        filename: `vyaparvoice-records-${new Date().toISOString().slice(0, 10)}.pdf`,
      });
    } finally {
      setExportingPdf(false);
    }
  }

  // CRM Analytics Computations — derived exclusively from calls made & transacted order amounts
  const tradeAnalytics = computeTradeAnalytics(calls, records, user?.id);

  return (
    <div className="max-w-2xl mx-auto space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
          {mode === 'records'
            ? 'Records'
            : mode === 'analytics'
              ? 'CRM Analytics'
              : 'Call History'}
        </h2>

        <div
          role="tablist"
          aria-label="Records, Calls, and Analytics view"
          className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-slate-800 rounded-xl"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'records'}
            onClick={() => onSwitchMode('records')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
              mode === 'records'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            Records
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'calls'}
            onClick={() => onSwitchMode('calls')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
              mode === 'calls'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            Calls
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'analytics'}
            onClick={() => onSwitchMode('analytics')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors inline-flex items-center gap-1 ${
              mode === 'analytics'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            Analytics
          </button>
        </div>
      </div>

      {mode !== 'analytics' && (
        <>
          {/* Rounded Search Bar */}
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              aria-label="Search by contact, product or date"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by contact, product or date"
              className="w-full min-h-[44px] rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-10 pr-4 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-600"
            />
          </div>

          {/* Filter Pills & Export/Import Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              {(mode === 'records'
                ? ([
                    { id: 'all', label: 'All' },
                    { id: 'orders', label: 'Orders' },
                    { id: 'inquiries', label: 'Inquiries' },
                    { id: 'pending', label: 'Pending' },
                  ] as const)
                : ([
                    { id: 'all', label: 'All' },
                    { id: 'scheduled', label: 'Scheduled' },
                    { id: 'pending', label: 'Pending' },
                  ] as const)
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`min-h-[36px] px-4 rounded-full text-xs font-semibold whitespace-nowrap transition-colors ${
                    filter === tab.id
                      ? 'bg-emerald-600 text-white'
                      : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {mode === 'records' && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => exportRecordsToCsv(records, calls, undefined, user?.id)}
                  className="min-h-[34px] px-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                  CSV
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportRecordsPdf()}
                  disabled={exportingPdf}
                  className="min-h-[34px] px-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <FileDown className="w-3.5 h-3.5 text-sky-600" />
                  PDF
                </button>
                {canImport && (
                  <button
                    type="button"
                    onClick={() => {
                      setParsedRows([]);
                      setImportError('');
                      setImportSuccess('');
                      setShowImport(true);
                    }}
                    className="min-h-[34px] px-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300 inline-flex items-center gap-1 hover:bg-emerald-100"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Import
                  </button>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {/* List / Analytics Content */}
      {mode === 'analytics' ? (
        <div className="space-y-4">
          {/* Business Pulse — 3 Core Metrics (Calls Made, Purchases, Sales) */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 shadow-xs">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Business Pulse
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700 p-3.5">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 inline-flex items-center gap-1">
                  <Phone className="w-3 h-3" />
                  Calls Made
                </p>
                <p className="text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
                  {tradeAnalytics.callsMadeCount}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Across {tradeAnalytics.parties.filter((p) => p.callsCount > 0).length} contact
                  {tradeAnalytics.parties.filter((p) => p.callsCount > 0).length === 1 ? '' : 's'}
                </p>
              </div>

              <div className="rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-100 dark:border-sky-900/60 p-3.5">
                <p className="text-[11px] font-medium text-sky-800 dark:text-sky-300 inline-flex items-center gap-1">
                  <ArrowDownLeft className="w-3 h-3" />
                  Total Purchases
                </p>
                <p className="text-xl font-bold font-mono tabular-nums text-sky-950 dark:text-sky-100 mt-1 truncate">
                  {formatCurrency(tradeAnalytics.totalPurchases, 'INR')}
                </p>
                <p className="text-[11px] text-sky-700 dark:text-sky-300 mt-0.5">
                  {tradeAnalytics.purchaseOrdersCount} purchase order
                  {tradeAnalytics.purchaseOrdersCount === 1 ? '' : 's'}
                </p>
              </div>

              <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-100 dark:border-emerald-900/60 p-3.5">
                <p className="text-[11px] font-medium text-emerald-800 dark:text-emerald-300 inline-flex items-center gap-1">
                  <ArrowUpRight className="w-3 h-3" />
                  Total Sales
                </p>
                <p className="text-xl font-bold font-mono tabular-nums text-emerald-950 dark:text-emerald-100 mt-1 truncate">
                  {formatCurrency(tradeAnalytics.totalSales, 'INR')}
                </p>
                <p className="text-[11px] text-emerald-700 dark:text-emerald-300 mt-0.5">
                  {tradeAnalytics.salesOrdersCount} sale order
                  {tradeAnalytics.salesOrdersCount === 1 ? '' : 's'}
                </p>
              </div>
            </div>
          </div>

          {/* Orders Placed & Transaction Entries */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 inline-flex items-center gap-1.5">
                <ReceiptText className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                Orders &amp; Transactions ({tradeAnalytics.transactions.length})
              </h3>
            </div>
            {tradeAnalytics.transactions.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No completed or billed order transactions yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {tradeAnalytics.transactions.map((tx) => {
                  const isLinkableCall = callById.has(tx.callId);
                  return (
                    <div
                      key={tx.id}
                      className="py-3 first:pt-0 last:pb-0 space-y-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`px-2 py-0.5 rounded-md text-[10px] font-semibold shrink-0 ${
                                tx.side === 'sale'
                                  ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300'
                              }`}
                            >
                              {tx.side === 'sale' ? 'Sale' : 'Purchase'}
                            </span>
                            <p className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                              {tx.partyName}
                            </p>
                            <span className="text-[10px] text-slate-500 dark:text-slate-400">
                              · {tx.statusLabel}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                            {formatDateTime(tx.date)}
                            {tx.referenceNumber ? ` · Ref: ${tx.referenceNumber}` : ''}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <p
                            className={`text-sm font-bold font-mono tabular-nums ${
                              tx.side === 'sale'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-sky-700 dark:text-sky-400'
                            }`}
                          >
                            {formatCurrency(tx.totalAmount, tx.currency)}
                          </p>
                          {isLinkableCall && (
                            <button
                              type="button"
                              onClick={() => onSelectCall(tx.callId)}
                              className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                            >
                              View Bill
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="rounded-xl bg-slate-50/80 dark:bg-slate-800/50 px-3 py-1.5 space-y-1">
                        {tx.items.map((item) => (
                          <div
                            key={item.id}
                            className="flex items-center justify-between gap-2 text-[11px]"
                          >
                            <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                              {item.productName}
                              {item.quantity !== null
                                ? ` · ${item.quantity.toLocaleString('en-IN')} ${item.unit}`.trimEnd()
                                : ''}
                            </span>
                            <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                              {formatCurrency(item.totalAmount, item.currency)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Specific Products Involved */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 shadow-xs">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 inline-flex items-center gap-1.5">
              <Package className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              Products Involved ({tradeAnalytics.products.length})
            </h3>
            {tradeAnalytics.products.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No transacted products recorded yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {tradeAnalytics.products.map((prod) => (
                  <div
                    key={prod.key}
                    className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {prod.productName}
                        </p>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 ${
                            prod.side === 'sale'
                              ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                              : 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300'
                          }`}
                        >
                          {prod.side === 'sale' ? 'Sold' : 'Purchased'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {prod.totalQuantity > 0
                          ? `${prod.totalQuantity.toLocaleString('en-IN')} ${prod.unit}`.trim()
                          : 'Qty recorded'}{' '}
                        · {prod.orderCount} order{prod.orderCount === 1 ? '' : 's'}
                      </p>
                    </div>
                    <span className="text-xs font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 shrink-0">
                      {formatCurrency(prod.totalAmount, prod.currency)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Purchase / Sales History & Calls Made per Party */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2.5 shadow-xs">
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Party History — Calls &amp; Transactions
            </h3>
            {tradeAnalytics.parties.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No calls or trade transactions yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {tradeAnalytics.parties.map((p) => (
                  <button
                    key={p.name}
                    type="button"
                    onClick={() => {
                      if (callById.has(p.latestCallId)) {
                        onSelectCall(p.latestCallId);
                      }
                    }}
                    className="w-full py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3 text-left"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {p.name}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {p.callsCount} call{p.callsCount === 1 ? '' : 's'} made
                        {p.ordersCount > 0
                          ? ` · ${p.ordersCount} order${p.ordersCount === 1 ? '' : 's'}`
                          : ''}
                      </p>
                    </div>
                    <div className="text-right shrink-0 space-y-0.5">
                      {p.salesAmount > 0 && (
                        <p className="text-xs font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                          Sales: {formatCurrency(p.salesAmount, 'INR')}
                        </p>
                      )}
                      {p.purchasesAmount > 0 && (
                        <p className="text-xs font-bold font-mono tabular-nums text-sky-700 dark:text-sky-400">
                          Purchases: {formatCurrency(p.purchasesAmount, 'INR')}
                        </p>
                      )}
                      {p.salesAmount === 0 && p.purchasesAmount === 0 && (
                        <p className="text-[11px] font-mono text-slate-400">—</p>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : mode === 'records' ? (
        <div className="space-y-2.5">
          {filteredBills.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 text-center text-sm text-slate-500 dark:text-slate-400">
              No records match this filter.
            </div>
          ) : (
            filteredBills.map((bill, idx) => {
              const iconBg =
                idx % 2 === 0
                  ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400'
                  : 'bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-400';
              const itemsPreview = bill.items
                .map((rec) => {
                  const name = rec.product_name || rec.title;
                  return rec.quantity !== null
                    ? `${name} (${rec.quantity.toLocaleString('en-IN')} ${rec.unit})`.trim()
                    : name;
                })
                .join(', ');

              return (
                <button
                  key={bill.callId}
                  type="button"
                  disabled={bill.isImported}
                  onClick={() => {
                    if (!bill.isImported) onSelectCall(bill.callId);
                  }}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 rounded-2xl p-4 flex items-center justify-between gap-3 text-left shadow-xs transition-all disabled:opacity-95"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${iconBg}`}
                    >
                      <FileText className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {(bill.sourceCall ? getCallPartnerName(bill.sourceCall, user?.id) : null) ||
                          (bill.isImported ? `Imported CSV (${bill.items[0]?.title})` : bill.items[0]?.title)}
                        {bill.items.length > 1 && (
                          <span className="ml-1.5 text-xs font-normal text-slate-500 dark:text-slate-400">
                            · {bill.items.length} items
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-slate-600 dark:text-slate-300 truncate mt-0.5">
                        {itemsPreview}
                        {bill.totalAmount !== null
                          ? ` · ${formatCurrency(bill.totalAmount, bill.currency)}`
                          : ''}
                      </p>
                      <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                        {formatDateTime(bill.createdAt)}
                      </p>
                    </div>
                  </div>

                  <span
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold shrink-0 ${
                      bill.allApproved
                        ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                        : 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    {bill.allApproved ? 'Approved' : 'Pending'}
                  </span>
                </button>
              );
            })
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredCalls.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 text-center text-sm text-slate-500 dark:text-slate-400">
              No calls match this filter.
            </div>
          ) : (
            filteredCalls.map((call) => {
              const sum = summaryByCall.get(call.id);
              const isApproved = sum?.approval_status === 'Approved';
              const isScheduled = call.call_status === 'scheduled';
              return (
                <div
                  key={call.id}
                  className="w-full bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 rounded-2xl p-4 flex items-center justify-between gap-3 shadow-xs transition-all"
                >
                  <button
                    type="button"
                    onClick={() =>
                      call.call_status === 'active'
                        ? onResumeCall(call)
                        : !isScheduled
                          ? onSelectCall(call.id)
                          : undefined
                    }
                    className="flex items-center gap-3.5 min-w-0 flex-1 text-left"
                  >
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                        call.call_status === 'active'
                          ? 'bg-emerald-600 text-white'
                          : isScheduled
                            ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300'
                            : 'bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-400'
                      }`}
                    >
                      {isScheduled ? (
                        <CalendarClock className="w-4 h-4" />
                      ) : (
                        <Phone className="w-4 h-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {getCallPartnerName(call, user?.id)}
                      </p>
                      <p className="text-xs text-slate-600 dark:text-slate-300 truncate mt-0.5">
                        {getLanguageLabel(call.source_language)} ↔{' '}
                        {getLanguageLabel(call.target_language)} ·{' '}
                        <span className="font-mono tabular-nums">
                          {call.call_status === 'active'
                            ? 'In Progress'
                            : isScheduled
                              ? 'Scheduled'
                              : formatDuration(call.duration_seconds)}
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5 inline-flex items-center gap-2">
                        <span>{formatDateTime(call.scheduled_at || call.started_at)}</span>
                        {hasCallRecording(call) && (
                          <span className="inline-flex items-center gap-0.5 text-emerald-700 dark:text-emerald-400 font-medium">
                            <Mic className="w-3 h-3" /> Recorded
                          </span>
                        )}
                      </p>
                    </div>
                  </button>

                  <div className="flex items-center gap-2 shrink-0">
                    {isScheduled && onStartScheduledCall ? (
                      <button
                        type="button"
                        onClick={() => void onStartScheduledCall(call)}
                        className="min-h-[34px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1"
                      >
                        <Play className="w-3 h-3 fill-current" />
                        Start
                      </button>
                    ) : (
                      <>
                        <span
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold ${
                            call.call_status === 'active' || isApproved
                              ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                              : 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {call.call_status === 'active'
                            ? 'Live'
                            : isApproved
                              ? 'Approved'
                              : 'Pending'}
                        </span>
                        <ChevronRight className="w-4 h-4 text-slate-400" />
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* CSV Import Modal */}
      {showImport && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Import trade records from CSV"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
        >
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                Import Records from CSV
              </h3>
              <button
                type="button"
                onClick={() => setShowImport(false)}
                aria-label="Close CSV import dialog"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800 rounded-xl p-3">
              <span>Upload a CSV with product, quantity, unit, and rate columns.</span>
              <button
                type="button"
                onClick={downloadSampleRecordsCsv}
                className="text-emerald-700 dark:text-emerald-400 font-semibold inline-flex items-center gap-1 shrink-0 hover:underline"
              >
                <Download className="w-3.5 h-3.5" />
                Sample
              </button>
            </div>

            <input
              type="file"
              accept=".csv,text/csv"
              aria-label="Choose CSV file to import"
              onChange={(e) => void handleCsvFileChange(e)}
              className="w-full text-xs text-slate-700 dark:text-slate-300 file:mr-3 file:py-2 file:px-3 file:rounded-xl file:border-0 file:text-xs file:font-semibold file:bg-emerald-50 dark:file:bg-emerald-950 file:text-emerald-700 dark:file:text-emerald-300"
            />

            {parsedRows.length > 0 && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-1.5 max-h-40 overflow-y-auto text-xs">
                <p className="font-semibold text-slate-800 dark:text-slate-200">
                  Preview ({parsedRows.length} rows ready)
                </p>
                {parsedRows.slice(0, 5).map((r, i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300"
                  >
                    <span className="truncate">{r.product_name}</span>
                    <span className="font-mono shrink-0">
                      {r.quantity ?? '—'} {r.unit} · {formatCurrency(r.total_amount, r.currency)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {importError && (
              <p className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-xl px-3 py-2">
                {importError}
              </p>
            )}

            {importSuccess && (
              <p className="text-xs text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 rounded-xl px-3 py-2">
                {importSuccess}
              </p>
            )}

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setShowImport(false)}
                className="h-11 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={parsedRows.length === 0 || importing}
                onClick={() => void handleConfirmImport()}
                className="h-11 rounded-xl bg-gradient-to-r from-[#10B981] to-[#0D9488] text-white text-xs font-semibold disabled:opacity-50"
              >
                {importing ? 'Importing...' : `Import ${parsedRows.length} Row(s)`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
