import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ClipboardCheck,
  FileDown,
  FileSpreadsheet,
  FileText,
  Pencil,
  ReceiptText,
  RefreshCw,
  Share2,
  Trash2,
} from 'lucide-react';
import type {
  ActionItem,
  BusinessRecord,
  BusinessStatus,
  DocumentTemplate,
  Project,
  TeamMember,
  UserProfile,
  UserRole,
} from '../types';
import {
  formatCurrency,
  formatDateTime,
  formatDuration,
  getApprovalTone,
  getCallPartnerName,
  getLanguageLabel,
} from '../lib/format';
import { apiFetch } from '../lib/api';
import {
  buildCallDetailsFromSnap,
  buyerFinishFs,
  deleteCallFs,
  saveCallSummaryExtractionFs,
  toggleActionItemFs,
  updateRecordFs,
  updateSummaryFs,
  type WorkspaceSnapshotData,
} from '../lib/firestoreStore';
import { exportDocumentToPdf, exportRecordsToCsv } from '../lib/exportUtils';
import { CallRecordingProofControls } from './CallRecordingProofControls';

interface CallDetailSummaryViewProps {
  callId: string;
  snapshot: WorkspaceSnapshotData;
  workspaceId: string;
  projects: Project[];
  templates?: DocumentTemplate[];
  user: UserProfile;
  actor: TeamMember;
  activeRole?: UserRole;
  onBack: () => void;
  onWorkspaceRefresh: () => Promise<void>;
}

const BUSINESS_STATUSES: BusinessStatus[] = [
  'Discussed',
  'Proposed',
  'Negotiating',
  'Agreed',
  'Ordered',
  'Delivered',
  'Cancelled',
];

function computeLineTotal(rec: BusinessRecord): number | null {
  if (typeof rec.quantity === 'number' && typeof rec.unit_price === 'number') {
    return Math.round(rec.quantity * rec.unit_price * 100) / 100;
  }
  return rec.total_amount;
}

function summarizeBillTotals(records: BusinessRecord[]) {
  let grandTotal = 0;
  let pricedCount = 0;
  const currency = records[0]?.currency || 'INR';

  for (const rec of records) {
    const lineTotal = computeLineTotal(rec);
    if (typeof lineTotal === 'number') {
      grandTotal += lineTotal;
      pricedCount += 1;
    }
  }

  return {
    grandTotal: pricedCount > 0 ? Math.round(grandTotal * 100) / 100 : null,
    pricedCount,
    hasUnpricedItems: pricedCount < records.length,
    currency,
  };
}

export function CallDetailSummaryView({
  callId,
  snapshot,
  workspaceId,
  projects,
  templates = [],
  user,
  actor,
  activeRole = 'Owner',
  onBack,
  onWorkspaceRefresh,
}: CallDetailSummaryViewProps) {
  const detail = useMemo(
    () => buildCallDetailsFromSnap(snapshot, callId),
    [snapshot, callId]
  );
  const [error, setError] = useState<string>('');
  const [mode, setMode] = useState<'summary' | 'edit' | 'transcript'>('summary');
  const [generating, setGenerating] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [exportingPdf, setExportingPdf] = useState<boolean>(false);
  const [summaryDraft, setSummaryDraft] = useState<string>(detail?.summary?.summary_text ?? '');
  const [editingRecords, setEditingRecords] = useState<BusinessRecord[]>(detail?.records ?? []);
  const [selectedProjectId, setSelectedProjectId] = useState<string>(detail?.call.project_id ?? '');
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [statusMessage, setStatusMessage] = useState<string>('');
  const autoSummarizedCallIdRef = useRef<string>('');
  const loading = false;

  const canEdit = activeRole !== 'Viewer';
  const canApprove = activeRole === 'Owner' || activeRole === 'Manager';
  const canDelete = activeRole === 'Owner' || activeRole === 'Manager';

  useEffect(() => {
    if (templates.length > 0 && !selectedTemplateId) {
      const def = templates.find((t) => t.is_default) ?? templates[0];
      if (def) setSelectedTemplateId(def.id);
    }
  }, [templates, selectedTemplateId]);

  const selectedTemplate =
    templates.find((t) => t.id === selectedTemplateId) ??
    templates.find((t) => t.is_default) ??
    templates[0] ??
    null;

  // Keep local edit drafts synced with Firestore snapshot when not actively editing
  useEffect(() => {
    if (!detail || mode === 'edit') return;
    setSummaryDraft(detail.summary?.summary_text ?? '');
    setSelectedProjectId(detail.call.project_id ?? '');
    setEditingRecords(detail.records);
  }, [callId, mode, detail]);

  // Automatically generate AI summary once for newly completed calls with transcripts
  useEffect(() => {
    if (!detail || detail.summary || detail.transcripts.length === 0) return;
    if (autoSummarizedCallIdRef.current === callId) return;
    autoSummarizedCallIdRef.current = callId;

    let cancelled = false;
    setGenerating(true);
    setError('');
    void (async () => {
      try {
        const sumRes = await apiFetch(`/api/calls/${callId}/summarize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            call_context: detail.call,
            transcripts: detail.transcripts,
            caller_name: detail.call.caller_name || user.name,
          }),
        });
        const data = await sumRes.json().catch(() => ({}));
        if (!sumRes.ok) {
          throw new Error(
            data.error ||
              'Could not generate AI summary automatically. Tap Generate AI Summary below.'
          );
        }
        await saveCallSummaryExtractionFs(
          workspaceId,
          user,
          actor,
          detail.call,
          detail.summary,
          detail.records,
          detail.action_items,
          data
        );
        if (!cancelled) {
          await onWorkspaceRefresh();
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'Could not generate AI summary automatically. Tap Generate AI Summary below.'
          );
        }
      } finally {
        if (!cancelled) {
          setGenerating(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [callId, detail?.summary?.id, detail?.transcripts.length]);

  function flashMessage(msg: string) {
    setStatusMessage(msg);
    window.setTimeout(() => setStatusMessage(''), 3500);
  }

  function updateRecordAt(index: number, patch: Partial<BusinessRecord>) {
    setEditingRecords((prev) =>
      prev.map((rec, i) => {
        if (i !== index) return rec;
        const next = { ...rec, ...patch };
        next.total_amount = computeLineTotal(next);
        return next;
      })
    );
  }

  function updateSharedBillFields(patch: Partial<BusinessRecord>) {
    setEditingRecords((prev) => prev.map((rec) => ({ ...rec, ...patch })));
  }

  async function handleGenerateSummary() {
    if (!detail) return;
    setGenerating(true);
    setError('');
    try {
      const res = await apiFetch(`/api/calls/${callId}/summarize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          call_context: detail.call,
          transcripts: detail.transcripts,
          caller_name: detail.call.caller_name || user.name,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to generate AI summary.');
      await saveCallSummaryExtractionFs(
        workspaceId,
        user,
        actor,
        detail.call,
        detail.summary,
        detail.records,
        detail.action_items,
        data
      );
      await onWorkspaceRefresh();
      flashMessage('AI Call Summary generated for review.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Summary generation failed.');
    } finally {
      setGenerating(false);
    }
  }

  async function persistAllRecords(action: 'approve' | 'save'): Promise<BusinessRecord[]> {
    if (!detail) return [];
    const updatedList: BusinessRecord[] = [];
    for (const rec of editingRecords) {
      const original = detail.records.find((r) => r.id === rec.id) ?? rec;
      const computed = computeLineTotal(rec);
      const nextProjectId = selectedProjectId || null;
      await updateRecordFs(workspaceId, actor, original, {
        ...rec,
        total_amount: computed,
        project_id: nextProjectId,
        action: action === 'approve' ? 'approve' : undefined,
      });
      updatedList.push({
        ...rec,
        total_amount: computed,
        project_id: nextProjectId,
        approval_status: action === 'approve' ? 'Approved' : original.approval_status,
      });
    }
    return updatedList;
  }

  async function handleApproveAndSave() {
    if (!detail?.summary || !canApprove || detail.summary.approval_status === 'Approved') return;
    setSaving(true);
    setError('');
    try {
      const updatedRecords = await persistAllRecords('approve');
      const updatedSnap: WorkspaceSnapshotData = {
        ...snapshot,
        records: snapshot.records.map(
          (r) => updatedRecords.find((u) => u.id === r.id) ?? r
        ),
      };
      await updateSummaryFs(workspaceId, user, actor, updatedSnap, detail.summary, {
        summary_text: summaryDraft,
        action: 'approve',
      });
      await onWorkspaceRefresh();
      setMode('summary');
      flashMessage('Order confirmed, locked, and sent to the receiver project folder.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  }

  async function handleBuyerFinishOrder(groupId: string) {
    setSaving(true);
    setError('');
    try {
      await buyerFinishFs(workspaceId, user, actor, snapshot, groupId);
      await onWorkspaceRefresh();
      flashMessage('Delivery and cash settlement confirmed. Order completed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Order confirmation failed.');
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveEdits() {
    if (!detail?.summary || !canEdit) return;
    setSaving(true);
    setError('');
    try {
      await persistAllRecords('save');
      await updateSummaryFs(workspaceId, user, actor, snapshot, detail.summary, {
        summary_text: summaryDraft,
        action: 'mark_review',
      });
      await onWorkspaceRefresh();
      setMode('summary');
      flashMessage('Summary changes saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActionItem(item: ActionItem) {
    if (!canEdit) return;
    try {
      await toggleActionItemFs(item);
      await onWorkspaceRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update action item.');
    }
  }

  async function handleDeleteCall() {
    if (!canDelete || !detail) return;
    try {
      await deleteCallFs(workspaceId, actor, snapshot, detail.call);
      await onWorkspaceRefresh();
      onBack();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    }
  }

  async function handleExportPdf() {
    if (!detail) return;
    const partyName = getCallPartnerName(detail.call, user?.id);
    setExportingPdf(true);
    try {
      await exportDocumentToPdf({
        title: selectedTemplate
          ? `${selectedTemplate.doc_type} — ${partyName}`
          : `Order Bill — ${partyName}`,
        template: selectedTemplate,
        call: detail.call,
        records: detail.records,
        summary: detail.summary,
        user,
      });
      flashMessage('PDF document downloaded.');
    } finally {
      setExportingPdf(false);
    }
  }

  function handleExportCsv() {
    if (!detail) return;
    exportRecordsToCsv(
      detail.records,
      [detail.call],
      `vyaparvoice-${detail.call.room_code}.csv`,
      user?.id
    );
    flashMessage('CSV exported.');
  }

  async function handleShareSummary() {
    if (!detail?.summary) return;
    const partyName = getCallPartnerName(detail.call, user?.id);
    const records = detail.records;
    const billSummary = summarizeBillTotals(records);
    const primaryRec = records[0];

    const itemLines = records.map((rec, idx) => {
      const qtyStr =
        rec.quantity !== null ? `${rec.quantity.toLocaleString('en-IN')} ${rec.unit}`.trim() : 'Qty open';
      const rateStr =
        rec.unit_price !== null
          ? `${formatCurrency(rec.unit_price, rec.currency)}${rec.unit ? `/${rec.unit}` : ''}`
          : 'Rate pending';
      const amt = computeLineTotal(rec);
      const amtStr = amt !== null ? formatCurrency(amt, rec.currency) : '—';
      return `${idx + 1}. ${rec.product_name || rec.title} — ${qtyStr} | ${rateStr} | ${amtStr}`;
    });

    const lines = [
      `VyaparVoice ${selectedTemplate?.doc_type || 'Order Bill'} (#${detail.call.room_code}) — ${partyName}`,
      detail.call.contact_business && detail.call.caller_id === user?.id
        ? `Business: ${detail.call.contact_business}`
        : '',
      `Date: ${formatDateTime(detail.call.started_at)}`,
      `Approval: ${detail.summary.approval_status}`,
      '',
      records.length > 0
        ? [
            `Items (${records.length}):`,
            ...itemLines,
            `Grand Total: ${
              billSummary.grandTotal !== null
                ? formatCurrency(billSummary.grandTotal, billSummary.currency)
                : 'Pending pricing'
            }`,
            primaryRec?.delivery_date ? `Delivery: ${primaryRec.delivery_date}` : '',
            primaryRec?.payment_terms ? `Payment Terms: ${primaryRec.payment_terms}` : '',
            primaryRec ? `Stage: ${primaryRec.business_status}` : '',
          ]
            .filter(Boolean)
            .join('\n')
        : '',
      '',
      `Summary: ${detail.summary.summary_text}`,
    ]
      .filter((line, i, arr) => !(line === '' && arr[i - 1] === ''))
      .join('\n');

    if (navigator.share) {
      try {
        await navigator.share({
          title: `VyaparVoice Order Bill — ${partyName}`,
          text: lines,
        });
        return;
      } catch {
        // Fall through to clipboard copy
      }
    }

    await navigator.clipboard.writeText(lines);
    flashMessage('Order bill copied to clipboard.');
  }

  if (loading) {
    return (
      <div className="max-w-2xl mx-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6">
        <div className="h-5 w-44 bg-slate-100 dark:bg-slate-800 rounded animate-pulse mb-4" />
        <div className="h-4 w-full bg-slate-100 dark:bg-slate-800 rounded animate-pulse mb-2" />
        <div className="h-4 w-3/4 bg-slate-100 dark:bg-slate-800 rounded animate-pulse" />
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="max-w-2xl mx-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6">
        <p className="text-sm text-red-700 dark:text-red-300">{error || 'Call not found.'}</p>
        <button
          type="button"
          onClick={onBack}
          className="mt-4 min-h-[44px] inline-flex items-center gap-2 text-sm font-semibold text-emerald-700 dark:text-emerald-400"
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </button>
      </div>
    );
  }

  const { call, transcripts, summary, action_items } = detail;
  const partnerName = getCallPartnerName(call, user?.id);
  const initial = (partnerName[0] || 'C').toUpperCase();
  const isOrderConfirmed = summary?.approval_status === 'Approved';

  // Edit Single Bill & Summary View (only allowed before order is confirmed)
  if (mode === 'edit' && summary && !isOrderConfirmed) {
    const primaryRec = editingRecords[0] ?? null;
    const billTotals = summarizeBillTotals(editingRecords);

    return (
      <div className="max-w-2xl mx-auto space-y-4">
        <button
          type="button"
          onClick={() => setMode('summary')}
          className="min-h-[44px] inline-flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100"
        >
          <ArrowLeft className="w-4 h-4" />
          Edit Order Bill &amp; Summary
        </button>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
          <div className="p-5 sm:p-6 space-y-4">
            {editingRecords.length > 0 && (
              <>
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    Bill Line Items ({editingRecords.length})
                  </h3>
                  <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                    #{call.room_code}
                  </span>
                </div>

                <div className="space-y-3">
                  {editingRecords.map((rec, idx) => {
                    const lineTotal = computeLineTotal(rec);
                    return (
                      <div
                        key={rec.id}
                        className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/60 p-3.5 space-y-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                            Item {idx + 1}
                          </span>
                          <span className="text-xs font-bold font-mono tabular-nums text-emerald-800 dark:text-emerald-300">
                            {formatCurrency(lineTotal, rec.currency)}
                          </span>
                        </div>

                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                            Product
                          </label>
                          <input
                            type="text"
                            value={rec.product_name}
                            onChange={(e) =>
                              updateRecordAt(idx, {
                                product_name: e.target.value,
                                title: e.target.value || rec.title,
                              })
                            }
                            className="w-full min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-600"
                          />
                        </div>

                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                              Qty
                            </label>
                            <input
                              type="number"
                              value={rec.quantity ?? ''}
                              onChange={(e) =>
                                updateRecordAt(idx, {
                                  quantity: e.target.value === '' ? null : Number(e.target.value),
                                })
                              }
                              className="w-full min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                              Unit
                            </label>
                            <input
                              type="text"
                              value={rec.unit}
                              onChange={(e) => updateRecordAt(idx, { unit: e.target.value })}
                              placeholder="kg, dozen"
                              className="w-full min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-sm text-slate-900 dark:text-slate-100"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                              Rate ({rec.currency})
                            </label>
                            <input
                              type="number"
                              step="0.01"
                              value={rec.unit_price ?? ''}
                              onChange={(e) =>
                                updateRecordAt(idx, {
                                  unit_price: e.target.value === '' ? null : Number(e.target.value),
                                })
                              }
                              className="w-full min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Combined Bill Total */}
                <div className="w-full min-h-[46px] rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 px-3.5 py-2 flex items-center justify-between">
                  <span className="text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                    Bill Grand Total ({editingRecords.length}{' '}
                    {editingRecords.length === 1 ? 'item' : 'items'})
                  </span>
                  <span className="text-base font-bold font-mono tabular-nums text-emerald-900 dark:text-emerald-100">
                    {formatCurrency(billTotals.grandTotal, billTotals.currency)}
                  </span>
                </div>

                {/* Shared Bill Delivery & Deal Stage */}
                {primaryRec && (
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Delivery
                      </label>
                      <input
                        type="text"
                        value={primaryRec.delivery_date}
                        onChange={(e) =>
                          updateSharedBillFields({ delivery_date: e.target.value })
                        }
                        placeholder="Not confirmed"
                        className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 text-sm text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Deal Stage
                      </label>
                      <select
                        value={primaryRec.business_status}
                        onChange={(e) =>
                          updateSharedBillFields({
                            business_status: e.target.value as BusinessStatus,
                          })
                        }
                        className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 text-sm text-slate-900 dark:text-slate-100"
                      >
                        {BUSINESS_STATUSES.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
              </>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Project Assignment
              </label>
              <select
                value={selectedProjectId}
                onChange={(e) => setSelectedProjectId(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 text-sm text-slate-900 dark:text-slate-100"
              >
                <option value="">No project assigned</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Notes &amp; Key Discussion
              </label>
              <textarea
                rows={3}
                value={summaryDraft}
                onChange={(e) => setSummaryDraft(e.target.value)}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-3 text-sm text-slate-800 dark:text-slate-100 leading-relaxed focus:outline-none focus:border-emerald-600"
              />
            </div>

            {error && (
              <p className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-xl px-3 py-2">
                {error}
              </p>
            )}

            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                type="button"
                onClick={() => setMode('summary')}
                className="h-12 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-semibold text-sm hover:bg-slate-50 dark:hover:bg-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveEdits}
                disabled={saving}
                className="h-12 rounded-2xl bg-gradient-to-r from-[#10B981] to-[#0D9488] text-white font-semibold text-sm inline-flex items-center justify-center gap-1.5"
              >
                <Check className="w-4 h-4" />
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Call Summary & Single Consolidated Bill View
  const approvalTone = summary ? getApprovalTone(summary.approval_status) : null;
  const billSummary = summarizeBillTotals(detail.records);
  const primaryRec = detail.records[0] ?? null;

  const taxPct = selectedTemplate?.show_tax_column ? selectedTemplate.tax_rate_percent : 0;
  const taxAmount =
    billSummary.grandTotal !== null && taxPct > 0
      ? Math.round(billSummary.grandTotal * (taxPct / 100) * 100) / 100
      : 0;
  const finalWithTax =
    billSummary.grandTotal !== null
      ? Math.round((billSummary.grandTotal + taxAmount) * 100) / 100
      : null;

  return (
    <div className="max-w-2xl mx-auto space-y-4">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="min-h-[44px] inline-flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100"
        >
          <ArrowLeft className="w-4 h-4" />
          Call Summary
        </button>

        <div className="flex items-center gap-1.5 flex-wrap">
          {detail.records.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => void handleExportPdf()}
                disabled={exportingPdf}
                aria-label="Export PDF invoice or purchase order"
                className="min-h-[40px] px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <FileDown className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                PDF
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                aria-label="Export CSV spreadsheet"
                className="min-h-[40px] px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                CSV
              </button>
            </>
          )}
          {summary && (
            <button
              type="button"
              onClick={() => void handleShareSummary()}
              aria-label="Share or copy order summary"
              title="Copy / Share summary"
              className="min-h-[40px] px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Share2 className="w-3.5 h-3.5" />
              Share
            </button>
          )}
          <button
            type="button"
            onClick={() => setMode(mode === 'transcript' ? 'summary' : 'transcript')}
            className="min-h-[40px] px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1"
          >
            <FileText className="w-3.5 h-3.5" />
            {mode === 'transcript' ? 'Summary' : `Transcript (${transcripts.length})`}
          </button>
          {canDelete && (
            <button
              type="button"
              onClick={handleDeleteCall}
              aria-label="Delete call"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Contact Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex items-center justify-between gap-3 shadow-xs">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 rounded-full bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-semibold text-base flex items-center justify-center shrink-0">
            {initial}
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
              {partnerName}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {formatDateTime(call.started_at)} · Duration:{' '}
              <span className="font-mono tabular-nums">{formatDuration(call.duration_seconds)}</span>
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleGenerateSummary}
          disabled={generating || transcripts.length === 0 || !canEdit || isOrderConfirmed}
          title={isOrderConfirmed ? 'Order confirmed and locked' : 'Regenerate AI summary'}
          aria-label="Regenerate AI summary"
          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
        >
          <RefreshCw className={`w-4 h-4 ${generating ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Two-Party Call Recording Proof Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2.5 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Call Recording &amp; Agreement Proof
          </p>
          <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
            Room #{call.room_code}
          </span>
        </div>
        <CallRecordingProofControls
          call={call}
          currentUserId={user?.id}
          user={user}
          actor={actor}
          canEdit={canEdit}
          onSaved={onWorkspaceRefresh}
        />
      </div>

      {statusMessage && (
        <div
          role="status"
          className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-200 text-xs font-medium px-4 py-3 rounded-2xl flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          {statusMessage}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-700 dark:text-red-300 text-xs font-medium px-4 py-3 rounded-2xl"
        >
          {error}
        </div>
      )}

      {mode === 'transcript' ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Preserved Call Transcript ({getLanguageLabel(call.source_language)} ↔{' '}
            {getLanguageLabel(call.target_language)})
          </h3>
          {transcripts.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 py-4">
              No transcript segments saved.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {transcripts.map((seg) => (
                <div key={seg.id} className="py-3 space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {seg.speaker_name}
                    </span>
                    <span className="font-mono tabular-nums">
                      {formatDuration(seg.timestamp_seconds)}
                    </span>
                  </div>
                  <p className="text-sm text-slate-900 dark:text-slate-100">{seg.transcript_text}</p>
                  <p className="text-xs text-emerald-800 dark:text-emerald-400">
                    {getLanguageLabel(seg.target_language)}: {seg.translated_text}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : !summary ? (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 text-center space-y-3">
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {generating
                ? 'Creating your call summary...'
                : transcripts.length === 0
                  ? 'No voice or text messages were recorded'
                  : 'Ready to summarize this call'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {generating
                ? 'Extracting order details, prices, and follow-ups from your call transcript.'
                : transcripts.length === 0
                  ? 'Speak during a live call or send a message to record translation history and generate a business summary.'
                  : 'Generate structured order details, prices, and follow-ups from the translated transcript.'}
            </p>
            <button
              type="button"
              onClick={handleGenerateSummary}
              disabled={generating || transcripts.length === 0 || !canEdit}
              className="h-12 px-5 rounded-2xl bg-gradient-to-r from-[#10B981] to-[#0D9488] text-white font-semibold text-sm inline-flex items-center gap-2 disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${generating ? 'animate-spin' : ''}`} />
              {generating ? 'Generating Summary...' : 'Generate AI Summary'}
            </button>
          </div>

          {transcripts.length > 0 && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Translation History ({getLanguageLabel(call.source_language)} ↔{' '}
                  {getLanguageLabel(call.target_language)})
                </h3>
                <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  {transcripts.length} {transcripts.length === 1 ? 'line' : 'lines'}
                </span>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {transcripts.map((seg) => (
                  <div key={seg.id} className="py-2.5 space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="font-semibold text-slate-800 dark:text-slate-200">
                        {seg.speaker_name} ({getLanguageLabel(seg.source_language)})
                      </span>
                      <span className="font-mono tabular-nums">
                        {formatDuration(seg.timestamp_seconds)}
                      </span>
                    </div>
                    <p className="text-sm text-slate-900 dark:text-slate-100">{seg.transcript_text}</p>
                    <p className="text-xs text-emerald-800 dark:text-emerald-400">
                      {getLanguageLabel(seg.target_language)}: {seg.translated_text}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Single Supermarket-Style Order Bill Card with Custom Template Support */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
            <div className="px-5 py-4 border-b border-dashed border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/60 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 flex items-center justify-center shrink-0">
                  <ReceiptText className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {selectedTemplate?.doc_type || 'Order Details'}
                  </h3>
                  <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                    Bill #{call.room_code} · {detail.records.length}{' '}
                    {detail.records.length === 1 ? 'item' : 'items'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {templates.length > 0 && (
                  <select
                    aria-label="Document template"
                    value={selectedTemplate?.id || ''}
                    onChange={(e) => setSelectedTemplateId(e.target.value)}
                    className="min-h-[32px] max-w-[165px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 text-[11px] font-semibold text-slate-700 dark:text-slate-200"
                  >
                    {templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                )}

                {approvalTone && (
                  <span
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold shrink-0 ${
                      summary.approval_status === 'Approved'
                        ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                        : 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800'
                    }`}
                  >
                    {summary.approval_status === 'AI Draft' ? 'Awaiting Approval' : approvalTone.label}
                  </span>
                )}
              </div>
            </div>

            {detail.records.length > 0 ? (
              <div className="p-5 space-y-4">
                {selectedTemplate && (
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
                    <span className="font-semibold text-slate-700 dark:text-slate-200">
                      {selectedTemplate.company_header}
                    </span>
                    {selectedTemplate.tax_id_gst && (
                      <span className="font-mono">GSTIN: {selectedTemplate.tax_id_gst}</span>
                    )}
                  </div>
                )}

                {/* Party & Date Receipt Meta */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400 pb-3 border-b border-dashed border-slate-200 dark:border-slate-700">
                  <div>
                    <span className="text-slate-400 dark:text-slate-500">Party: </span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {partnerName}
                    </span>
                    {primaryRec?.reference_number && (
                      <span className="ml-2 font-mono text-[11px] text-emerald-700 dark:text-emerald-400">
                        · Ref/PNR: {primaryRec.reference_number}
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {formatDateTime(call.started_at)}
                  </div>
                </div>

                {/* Single Consolidated Itemized Table */}
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-700 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                        <th className="pb-2 pr-2 w-6">#</th>
                        <th className="pb-2 pr-2">Item</th>
                        <th className="pb-2 px-2 text-right whitespace-nowrap">Qty</th>
                        <th className="pb-2 px-2 text-right whitespace-nowrap">Rate</th>
                        <th className="pb-2 pl-2 text-right whitespace-nowrap">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs sm:text-sm">
                      {detail.records.map((rec, idx) => {
                        const lineAmount = computeLineTotal(rec);
                        return (
                          <tr key={rec.id} className="align-top">
                            <td className="py-2.5 pr-2 font-mono text-slate-400 tabular-nums">
                              {idx + 1}
                            </td>
                            <td className="py-2.5 pr-2">
                              <p className="font-semibold text-slate-900 dark:text-slate-100">
                                {rec.product_name || rec.title || `Item ${idx + 1}`}
                              </p>
                              {rec.product_specifications && (
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                  {rec.product_specifications}
                                </p>
                              )}
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                              {rec.quantity !== null
                                ? `${rec.quantity.toLocaleString('en-IN')} ${rec.unit}`.trim()
                                : '—'}
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                              {rec.unit_price !== null
                                ? formatCurrency(rec.unit_price, rec.currency)
                                : '—'}
                            </td>
                            <td className="py-2.5 pl-2 text-right font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                              {lineAmount !== null ? formatCurrency(lineAmount, rec.currency) : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Bill Metadata & Grand Total */}
                <div className="pt-3 border-t border-dashed border-slate-300 dark:border-slate-700 space-y-3">
                  {primaryRec && (
                    <div className="grid grid-cols-2 gap-3 text-xs">
                      <div>
                        <span className="text-slate-400 dark:text-slate-500">Delivery: </span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {primaryRec.delivery_date || 'Not confirmed'}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-slate-400 dark:text-slate-500">Stage: </span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {primaryRec.business_status}
                        </span>
                      </div>
                      {primaryRec.payment_terms && (
                        <div className="col-span-2">
                          <span className="text-slate-400 dark:text-slate-500">Payment: </span>
                          <span className="font-medium text-slate-700 dark:text-slate-300">
                            {primaryRec.payment_terms}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="rounded-xl bg-emerald-50/80 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 px-3.5 py-2.5 space-y-1.5">
                    {taxPct > 0 && billSummary.grandTotal !== null && (
                      <>
                        <div className="flex items-center justify-between text-xs text-emerald-800 dark:text-emerald-300">
                          <span>Subtotal</span>
                          <span className="font-mono tabular-nums">
                            {formatCurrency(billSummary.grandTotal, billSummary.currency)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-xs text-emerald-800 dark:text-emerald-300">
                          <span>GST ({taxPct}%)</span>
                          <span className="font-mono tabular-nums">
                            {formatCurrency(taxAmount, billSummary.currency)}
                          </span>
                        </div>
                      </>
                    )}
                    <div className="flex items-center justify-between gap-3 pt-0.5">
                      <div>
                        <p className="text-xs font-bold text-emerald-950 dark:text-emerald-100">
                          Grand Total
                        </p>
                        <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
                          {detail.records.length}{' '}
                          {detail.records.length === 1 ? 'item' : 'items'}
                          {billSummary.grandTotal !== null && billSummary.hasUnpricedItems
                            ? ' · Partial (some rates pending)'
                            : billSummary.grandTotal === null
                              ? ' · Rates not finalized'
                              : ''}
                        </p>
                      </div>
                      <p className="text-lg font-bold font-mono tabular-nums text-emerald-900 dark:text-emerald-200">
                        {finalWithTax !== null
                          ? formatCurrency(finalWithTax, billSummary.currency)
                          : '—'}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <p className="p-5 text-xs text-slate-500 dark:text-slate-400">
                No structured product line items extracted.
              </p>
            )}
          </div>

          {/* Key Discussion Card */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3 shadow-xs">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Key Discussion
            </h3>
            <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed bg-slate-50 dark:bg-slate-800/70 border border-slate-100 dark:border-slate-800 rounded-xl p-3.5">
              {summary.summary_text}
            </p>

            {summary.structured_summary.conflicts_or_uncertainties.length > 0 && (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 p-3 space-y-1">
                <p className="text-xs font-semibold text-amber-800 dark:text-amber-300 inline-flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Uncertain or Negotiating Details
                </p>
                {summary.structured_summary.conflicts_or_uncertainties.map((c, idx) => (
                  <p key={idx} className="text-xs text-amber-900 dark:text-amber-200">
                    • {c}
                  </p>
                ))}
              </div>
            )}

            {summary.structured_summary.agreements.length > 0 && (
              <div className="space-y-1 pt-0.5">
                <p className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                  Agreed Points
                </p>
                {summary.structured_summary.agreements.map((ag, idx) => (
                  <p key={idx} className="text-xs text-slate-700 dark:text-slate-300">
                    • {ag}
                  </p>
                ))}
              </div>
            )}

            {action_items.length > 0 && (
              <div className="pt-1 space-y-1.5">
                <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Follow-up Action Items
                </p>
                {action_items.map((item) => (
                  <label
                    key={item.id}
                    className="flex items-start gap-2.5 py-1.5 cursor-pointer text-xs"
                  >
                    <input
                      type="checkbox"
                      disabled={!canEdit}
                      checked={item.status === 'Done'}
                      onChange={() => void handleToggleActionItem(item)}
                      className="mt-0.5 w-4 h-4 rounded border-slate-300 text-emerald-600"
                    />
                    <span
                      className={
                        item.status === 'Done'
                          ? 'line-through text-slate-400'
                          : 'text-slate-700 dark:text-slate-200'
                      }
                    >
                      {item.title}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>

          {/* Translation History Card directly in Call Summary */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Translation History ({getLanguageLabel(call.source_language)} ↔{' '}
                {getLanguageLabel(call.target_language)})
              </h3>
              <button
                type="button"
                onClick={() => setMode('transcript')}
                className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
              >
                Full view ({transcripts.length})
              </button>
            </div>
            {transcripts.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No translated utterances were recorded during this call.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {transcripts.map((seg) => (
                  <div key={seg.id} className="py-2.5 space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="font-semibold text-slate-800 dark:text-slate-200">
                        {seg.speaker_name} ({getLanguageLabel(seg.source_language)})
                      </span>
                      <span className="font-mono tabular-nums">
                        {formatDuration(seg.timestamp_seconds)}
                      </span>
                    </div>
                    <p className="text-sm text-slate-900 dark:text-slate-100">{seg.transcript_text}</p>
                    <p className="text-xs text-emerald-800 dark:text-emerald-400">
                      {getLanguageLabel(seg.target_language)}: {seg.translated_text}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Bottom Action Area: Locked once confirmed; Edit + Approve & Save only while unconfirmed */}
          {isOrderConfirmed ? (
            <div className="space-y-3 pt-1">
              <div className="rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-4 py-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <CheckCircle2 className="w-5 h-5 text-emerald-700 dark:text-emerald-400 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-emerald-950 dark:text-emerald-100">
                      Order Confirmed &amp; Locked
                    </p>
                    <p className="text-[11px] text-emerald-800 dark:text-emerald-300 truncate">
                      {primaryRec?.fulfillment_status === 'completed'
                        ? 'Delivered and payment settled — entered into system'
                        : primaryRec?.fulfillment_status === 'delivered_by_seller'
                          ? `${primaryRec.seller_name || getCallPartnerName(call, user?.id)} marked delivered — confirm receipt & cash payment`
                          : primaryRec?.fulfillment_status === 'awaiting_delivery'
                            ? `Sent to ${primaryRec.seller_name || getCallPartnerName(call, user?.id)}'s project folder — awaiting delivery`
                            : `Approved by ${summary.approved_by || 'Owner'}`}
                    </p>
                  </div>
                </div>
              </div>

              {primaryRec?.fulfillment_group_id &&
                primaryRec.fulfillment_status === 'delivered_by_seller' &&
                (!primaryRec.buyer_user_id || primaryRec.buyer_user_id === user?.id) && (
                  <button
                    type="button"
                    onClick={() => void handleBuyerFinishOrder(primaryRec.fulfillment_group_id!)}
                    disabled={saving}
                    className="w-full h-12 rounded-2xl bg-gradient-to-r from-[#10B981] to-[#0D9488] hover:from-[#059669] hover:to-[#0F766E] text-white font-semibold text-sm inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-50"
                  >
                    <Check className="w-4 h-4" />
                    {saving ? 'Confirming...' : 'Finish — Confirm Delivery & Payment'}
                  </button>
                )}
            </div>
          ) : !canEdit ? (
            <p className="text-center text-xs text-slate-500 dark:text-slate-400 py-1">
              Viewing as <strong>{activeRole}</strong> (read-only access)
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-3 pt-1">
              <button
                type="button"
                onClick={() => setMode('edit')}
                className="h-12 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-100 font-semibold text-sm inline-flex items-center justify-center gap-2 shadow-xs"
              >
                <Pencil className="w-4 h-4" />
                Edit
              </button>

              <button
                type="button"
                onClick={handleApproveAndSave}
                disabled={saving || !canApprove}
                title={
                  !canApprove
                    ? 'Only Owner or Manager roles can give final approval'
                    : undefined
                }
                className="h-12 rounded-2xl bg-gradient-to-r from-[#10B981] to-[#0D9488] hover:from-[#059669] hover:to-[#0F766E] text-white font-semibold text-sm inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-50"
              >
                <ClipboardCheck className="w-4 h-4" />
                {saving ? 'Saving...' : canApprove ? 'Approve & Save' : 'Manager Approval Only'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
