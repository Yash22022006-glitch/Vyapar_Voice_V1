import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronRight,
  FileDown,
  Folder,
  Link2,
  PackageCheck,
  Pencil,
  Plus,
  ReceiptText,
  Truck,
  X,
} from 'lucide-react';
import type {
  ActionItem,
  BusinessRecord,
  CallSession,
  DocumentTemplate,
  Project,
  ProjectCallLink,
  TeamMember,
  UserProfile,
  UserRole,
} from '../types';
import {
  formatCurrency,
  formatDateTime,
  getCallPartnerName,
} from '../lib/format';
import {
  buyerFinishFs,
  createProjectFs,
  linkCallToProjectFs,
  sellerFinishFs,
  sellerPricingFs,
  updateOrderReferenceFs,
  updateProjectFs,
  type WorkspaceSnapshotData,
} from '../lib/firestoreStore';
import { exportDocumentToPdf } from '../lib/exportUtils';
import { CallRecordingProofControls } from './CallRecordingProofControls';

interface ProjectsViewProps {
  projects: Project[];
  calls: CallSession[];
  records: BusinessRecord[];
  actionItems: ActionItem[];
  projectCallLinks?: ProjectCallLink[];
  templates?: DocumentTemplate[];
  user?: UserProfile | null;
  userId?: string;
  workspaceId: string;
  actor: TeamMember;
  snapshot: WorkspaceSnapshotData;
  initialSelectedProjectId?: string | null;
  activeRole?: UserRole;
  onSelectCall: (callId: string) => void;
  onWorkspaceRefresh: () => Promise<void>;
}

interface ItemCostDraft {
  unitPrice: string;
  totalAmount: string;
}

const PROJECT_STATUSES: Array<Project['status']> = ['Active', 'On Hold', 'Completed'];

export function ProjectsView({
  projects,
  calls,
  records,
  actionItems,
  projectCallLinks = [],
  templates = [],
  user = null,
  userId = '',
  workspaceId,
  actor,
  snapshot,
  initialSelectedProjectId = null,
  activeRole = 'Owner',
  onSelectCall,
  onWorkspaceRefresh,
}: ProjectsViewProps) {
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    initialSelectedProjectId
  );
  const [showCreate, setShowCreate] = useState<boolean>(false);
  const [name, setName] = useState<string>('');
  const [description, setDescription] = useState<string>('');
  const [creating, setCreating] = useState<boolean>(false);
  const [attachingCallId, setAttachingCallId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [fulfillingGroupId, setFulfillingGroupId] = useState<string | null>(null);
  const [savingBillGroupId, setSavingBillGroupId] = useState<string | null>(null);
  const [exportingGroupId, setExportingGroupId] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string>('');

  // Seller manual item cost drafts & reference/PNR drafts
  const [itemDrafts, setItemDrafts] = useState<Record<string, ItemCostDraft>>({});
  const [refDrafts, setRefDrafts] = useState<Record<string, string>>({});
  const [editingRefGroupId, setEditingRefGroupId] = useState<string | null>(null);

  const [editingProject, setEditingProject] = useState<boolean>(false);
  const [editStatus, setEditStatus] = useState<Project['status']>('Active');
  const [editNotes, setEditNotes] = useState<string>('');
  const [savingEdit, setSavingEdit] = useState<boolean>(false);

  const canEdit = activeRole !== 'Viewer';

  useEffect(() => {
    if (initialSelectedProjectId) {
      setSelectedProjectId(initialSelectedProjectId);
    }
  }, [initialSelectedProjectId]);

  const selectedProject = selectedProjectId
    ? projects.find((p) => p.id === selectedProjectId) ?? null
    : null;

  function flashNotice(msg: string) {
    setStatusNotice(msg);
    window.setTimeout(() => setStatusNotice(''), 4500);
  }

  function getItemDraft(item: BusinessRecord): ItemCostDraft {
    const existing = itemDrafts[item.id];
    if (existing) return existing;
    return {
      unitPrice: item.unit_price !== null && item.unit_price !== undefined ? String(item.unit_price) : '',
      totalAmount:
        item.total_amount !== null && item.total_amount !== undefined ? String(item.total_amount) : '',
    };
  }

  function updateItemUnitPrice(item: BusinessRecord, rawVal: string) {
    const cleaned = rawVal.trim();
    const num = cleaned === '' ? null : Number(cleaned);
    let nextTotal = getItemDraft(item).totalAmount;
    if (cleaned === '') {
      nextTotal = '';
    } else if (num !== null && Number.isFinite(num) && num >= 0 && item.quantity !== null) {
      nextTotal = String(Math.round(item.quantity * num * 100) / 100);
    }
    setItemDrafts((prev) => ({
      ...prev,
      [item.id]: { unitPrice: rawVal, totalAmount: nextTotal },
    }));
  }

  function updateItemTotalCost(item: BusinessRecord, rawVal: string) {
    const cleaned = rawVal.trim();
    const num = cleaned === '' ? null : Number(cleaned);
    let nextUnitPrice = getItemDraft(item).unitPrice;
    if (cleaned === '') {
      nextUnitPrice = '';
    } else if (
      num !== null &&
      Number.isFinite(num) &&
      num >= 0 &&
      item.quantity !== null &&
      item.quantity > 0
    ) {
      nextUnitPrice = String(Math.round((num / item.quantity) * 100) / 100);
    }
    setItemDrafts((prev) => ({
      ...prev,
      [item.id]: { unitPrice: nextUnitPrice, totalAmount: rawVal },
    }));
  }

  function buildOrderPricingPayload(groupId: string, items: BusinessRecord[], fallbackRef = '') {
    const payloadItems = items.map((item) => {
      const draft = getItemDraft(item);
      const parsedTotal = draft.totalAmount.trim() === '' ? null : Number(draft.totalAmount);
      const parsedRate = draft.unitPrice.trim() === '' ? null : Number(draft.unitPrice);
      return {
        id: item.id,
        unit_price: parsedRate !== null && Number.isFinite(parsedRate) && parsedRate >= 0 ? parsedRate : null,
        total_amount:
          parsedTotal !== null && Number.isFinite(parsedTotal) && parsedTotal >= 0
            ? parsedTotal
            : parsedRate !== null && Number.isFinite(parsedRate) && parsedRate >= 0 && item.quantity !== null
              ? Math.round(item.quantity * parsedRate * 100) / 100
              : null,
      };
    });
    const refVal =
      refDrafts[groupId] !== undefined ? refDrafts[groupId] : fallbackRef;
    return { items: payloadItems, reference_number: refVal.trim() };
  }

  async function handleCreateProject(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || !user) return;
    setCreating(true);
    setErrorMsg('');
    try {
      await createProjectFs(workspaceId, user, actor, { name, description });
      setName('');
      setDescription('');
      setShowCreate(false);
      await onWorkspaceRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not create project.');
    } finally {
      setCreating(false);
    }
  }

  function openProjectEdit(project: Project) {
    setEditStatus(project.status);
    setEditNotes(project.notes || '');
    setEditingProject(true);
  }

  async function handleSaveProjectEdit(e: FormEvent) {
    e.preventDefault();
    if (!selectedProject) return;
    setSavingEdit(true);
    setErrorMsg('');
    try {
      await updateProjectFs(workspaceId, actor, selectedProject.id, {
        status: editStatus,
        notes: editNotes,
      });
      setEditingProject(false);
      await onWorkspaceRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update project.');
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleAttachLastCall(callId: string) {
    if (!selectedProject || !callId) return;
    setAttachingCallId(callId);
    setErrorMsg('');
    try {
      await linkCallToProjectFs(
        workspaceId,
        actor,
        selectedProject.id,
        callId,
        records,
        actionItems
      );
      await onWorkspaceRefresh();
      flashNotice('Last call attached to this project as verifiable agreement proof.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not attach call.');
    } finally {
      setAttachingCallId(null);
    }
  }

  async function handleSaveSellerBill(
    groupId: string,
    items: BusinessRecord[],
    fallbackRef = ''
  ) {
    setSavingBillGroupId(groupId);
    setErrorMsg('');
    try {
      const payload = buildOrderPricingPayload(groupId, items, fallbackRef);
      const data = await sellerPricingFs(
        workspaceId,
        actor,
        snapshot.records,
        groupId,
        payload.items,
        payload.reference_number
      );
      await onWorkspaceRefresh();
      flashNotice(
        `Bill generated (${formatCurrency(data.grandTotal ?? 0, items[0]?.currency || 'INR')}).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save item costs.');
    } finally {
      setSavingBillGroupId(null);
    }
  }

  async function handleUpdateReferenceNumber(groupId: string, refValue: string) {
    setSavingBillGroupId(groupId);
    setErrorMsg('');
    try {
      await updateOrderReferenceFs(
        workspaceId,
        actor,
        snapshot.records,
        groupId,
        refValue.trim()
      );
      setEditingRefGroupId(null);
      await onWorkspaceRefresh();
      flashNotice('Order reference / PNR updated.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update reference number.');
    } finally {
      setSavingBillGroupId(null);
    }
  }

  async function handleSellerFinish(
    groupId: string,
    items: BusinessRecord[],
    fallbackRef = ''
  ) {
    if (!user) return;
    setFulfillingGroupId(groupId);
    setErrorMsg('');
    try {
      const payload = buildOrderPricingPayload(groupId, items, fallbackRef);
      const data = await sellerFinishFs(workspaceId, user, actor, snapshot, groupId, payload);
      await onWorkspaceRefresh();
      flashNotice(
        `Delivery marked finished & bill sent! Buyer notified${
          data.grandTotal > 0
            ? ` (${formatCurrency(data.grandTotal, items[0]?.currency || 'INR')})`
            : ''
        }.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setFulfillingGroupId(null);
    }
  }

  async function handleBuyerFinish(groupId: string) {
    if (!user) return;
    setFulfillingGroupId(groupId);
    setErrorMsg('');
    try {
      await buyerFinishFs(workspaceId, user, actor, snapshot, groupId);
      await onWorkspaceRefresh();
      flashNotice('Order receipt & cash payment confirmed and entered into system.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setFulfillingGroupId(null);
    }
  }

  async function handleDownloadOrderBillPdf(
    groupId: string,
    items: BusinessRecord[],
    first: BusinessRecord
  ) {
    setExportingGroupId(groupId);
    try {
      const defaultTpl = templates.find((t) => t.is_default) ?? templates[0] ?? null;
      const partyLabel =
        userId && first.seller_user_id === userId
          ? first.buyer_name || 'Buyer'
          : first.seller_name || 'Seller';
      const matchingCall = calls.find((c) => c.id === first.call_id) ?? null;

      // Apply unsaved local pricing values to exported preview rows if Seller is downloading before saving
      const previewItems = items.map((item) => {
        const draft = itemDrafts[item.id];
        if (!draft) return item;
        const rate = draft.unitPrice.trim() === '' ? item.unit_price : Number(draft.unitPrice);
        const total = draft.totalAmount.trim() === '' ? item.total_amount : Number(draft.totalAmount);
        return {
          ...item,
          unit_price: rate !== null && Number.isFinite(rate) ? rate : item.unit_price,
          total_amount: total !== null && Number.isFinite(total) ? total : item.total_amount,
          reference_number:
            refDrafts[groupId] !== undefined ? refDrafts[groupId].trim() : item.reference_number,
        };
      });

      await exportDocumentToPdf({
        title: `Order Bill — ${partyLabel}`,
        subtitle: `${previewItems.length} item(s)${
          previewItems[0]?.reference_number ? ` · Ref/PNR: ${previewItems[0].reference_number}` : ''
        }`,
        template: defaultTpl,
        call: matchingCall,
        records: previewItems,
        user,
        filename: `vyaparvoice-bill-${groupId}.pdf`,
      });
      flashNotice('Order bill PDF downloaded.');
    } finally {
      setExportingGroupId(null);
    }
  }

  if (selectedProject) {
    const linkedCallIds = new Set(
      projectCallLinks.filter((l) => l.project_id === selectedProject.id).map((l) => l.call_id)
    );
    const projectCalls = calls.filter(
      (c) => c.project_id === selectedProject.id || linkedCallIds.has(c.id)
    );
    const sortedCalls = [...calls].sort(
      (a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime()
    );

    const findLastRelevantCall = (first: BusinessRecord, isSeller: boolean): CallSession | null => {
      if (!first.call_id.startsWith('order-')) {
        const direct = sortedCalls.find((c) => c.id === first.call_id);
        if (direct) return direct;
      }
      const partnerId = isSeller ? first.buyer_user_id : first.seller_user_id;
      const partnerNameLower = ((isSeller ? first.buyer_name : first.seller_name) || '').toLowerCase();
      const partnerMatch = sortedCalls.find(
        (c) =>
          (partnerId && (c.caller_id === partnerId || c.participant_user_id === partnerId)) ||
          (partnerNameLower &&
            (c.contact_name.toLowerCase().includes(partnerNameLower) ||
              (c.caller_name || '').toLowerCase().includes(partnerNameLower)))
      );
      return partnerMatch ?? projectCalls[0] ?? sortedCalls[0] ?? null;
    };

    const projectRecords = records.filter((r) => r.project_id === selectedProject.id);
    const callIdSet = new Set(calls.map((c) => c.id));

    const orderGroupsMap = new Map<string, BusinessRecord[]>();
    for (const rec of projectRecords) {
      if (rec.fulfillment_group_id) {
        const list = orderGroupsMap.get(rec.fulfillment_group_id) ?? [];
        list.push(rec);
        orderGroupsMap.set(rec.fulfillment_group_id, list);
      }
    }
    const statusOrder = (st?: BusinessRecord['fulfillment_status']) =>
      st === 'awaiting_delivery' || !st ? 0 : st === 'delivered_by_seller' ? 1 : 2;

    const orderGroups = Array.from(orderGroupsMap.entries())
      .map(([groupId, items]) => {
        const first = items[0];
        const totalQty = items.reduce((acc, r) => acc + (r.quantity ?? 0), 0);
        const grandTotal = items.reduce((acc, r) => acc + (r.total_amount ?? 0), 0);
        return { groupId, items, first, totalQty, grandTotal };
      })
      .sort(
        (a, b) =>
          statusOrder(a.first.fulfillment_status) - statusOrder(b.first.fulfillment_status)
      );

    return (
      <div className="w-full max-w-2xl mx-auto space-y-4 overflow-x-hidden">
        <button
          type="button"
          onClick={() => {
            setEditingProject(false);
            setSelectedProjectId(null);
          }}
          className="min-h-[44px] inline-flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-200"
        >
          <ArrowLeft className="w-4 h-4" />
          Projects
        </button>

        {statusNotice && (
          <div
            role="status"
            className="text-xs text-emerald-800 dark:text-emerald-200 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 rounded-xl px-3.5 py-2.5 flex items-center gap-2 min-w-0"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span className="min-w-0 break-words">{statusNotice}</span>
          </div>
        )}

        {errorMsg && (
          <p
            role="alert"
            className="text-xs text-red-700 bg-red-50 dark:bg-red-950/50 dark:text-red-300 border border-red-200 dark:border-red-900 rounded-xl px-3 py-2 break-words"
          >
            {errorMsg}
          </p>
        )}

        <div className="w-full min-w-0 overflow-hidden bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4 shadow-xs">
          <div className="flex items-start justify-between gap-3 min-w-0">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                {selectedProject.status}
              </p>
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-0.5 break-words">
                {selectedProject.name}
              </h2>
              {selectedProject.description && (
                <p className="text-sm text-slate-600 dark:text-slate-400 mt-1 break-words">
                  {selectedProject.description}
                </p>
              )}
              {selectedProject.notes && !editingProject && (
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-2 break-words">
                  {selectedProject.notes}
                </p>
              )}
            </div>
            {canEdit && (
              <button
                type="button"
                onClick={() => openProjectEdit(selectedProject)}
                aria-label="Edit project status and notes"
                className="min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5 shrink-0 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Pencil className="w-3.5 h-3.5" />
                Edit
              </button>
            )}
          </div>

          {editingProject && (
            <form
              onSubmit={handleSaveProjectEdit}
              className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2.5"
            >
              <div className="grid grid-cols-3 gap-2">
                {PROJECT_STATUSES.map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setEditStatus(st)}
                    className={`min-h-[38px] rounded-xl border text-xs font-semibold ${
                      editStatus === st
                        ? 'bg-emerald-600 border-emerald-600 text-white'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
              <textarea
                rows={2}
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                placeholder="Project notes, target rates, or dispatch terms"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-2.5 text-xs text-slate-800 dark:text-slate-100"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingProject(false)}
                  className="min-h-[36px] px-3 text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="min-h-[36px] px-3.5 rounded-xl bg-emerald-600 text-white text-xs font-semibold inline-flex items-center gap-1"
                >
                  <Check className="w-3.5 h-3.5" />
                  {savingEdit ? 'Saving...' : 'Save'}
                </button>
              </div>
            </form>
          )}
        </div>

        {orderGroups.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 text-xs text-slate-500 dark:text-slate-400">
            No orders in this project yet.
          </div>
        ) : (
          <div className="space-y-3 min-w-0">
            <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-200 px-1">
              Orders &amp; Delivery ({orderGroups.length})
            </h3>
            {orderGroups.map(({ groupId, items, first, totalQty, grandTotal }) => {
              const isSeller = Boolean(userId && first.seller_user_id === userId);
              const isBuyer = Boolean(userId && first.buyer_user_id === userId);
              const status = first.fulfillment_status || 'awaiting_delivery';
              const isBusy = fulfillingGroupId === groupId;
              const isSavingBill = savingBillGroupId === groupId;
              const isSellerPricingMode = isSeller && status === 'awaiting_delivery' && canEdit;

              // Live total calculation from drafts when Seller is editing item costs
              const liveDraftTotal = items.reduce((acc, item) => {
                const d = getItemDraft(item);
                const parsedTotal = d.totalAmount.trim() === '' ? null : Number(d.totalAmount);
                const parsedRate = d.unitPrice.trim() === '' ? null : Number(d.unitPrice);
                if (parsedTotal !== null && Number.isFinite(parsedTotal) && parsedTotal >= 0) {
                  return acc + parsedTotal;
                }
                if (
                  parsedRate !== null &&
                  Number.isFinite(parsedRate) &&
                  parsedRate >= 0 &&
                  item.quantity !== null
                ) {
                  return acc + item.quantity * parsedRate;
                }
                return acc;
              }, 0);
              const displayTotal = isSellerPricingMode
                ? Math.round(liveDraftTotal * 100) / 100
                : grandTotal;
              const currentRef =
                refDrafts[groupId] !== undefined
                  ? refDrafts[groupId]
                  : first.reference_number || '';
              const hasGeneratedBill = Boolean(first.bill_generated_at || displayTotal > 0);

              const isFinishedDelivery = status !== 'awaiting_delivery';
              const lastRelevantCall = isFinishedDelivery
                ? findLastRelevantCall(first, isSeller)
                : null;
              const isLastCallLinked = lastRelevantCall
                ? linkedCallIds.has(lastRelevantCall.id) ||
                  lastRelevantCall.project_id === selectedProject.id
                : false;

              return (
                <div
                  key={groupId}
                  className="w-full min-w-0 overflow-hidden bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 shadow-xs"
                >
                  <div className="flex items-start justify-between gap-2 min-w-0">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                        {isSeller
                          ? isFinishedDelivery
                            ? `Delivery to ${first.buyer_name || 'Buyer'}`
                            : `Deliver to ${first.buyer_name || 'Buyer'}`
                          : `Order from ${first.seller_name || 'Seller'}`}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                        {items.length} {items.length === 1 ? 'item' : 'items'}
                        {totalQty > 0 ? ` · Total Qty: ${totalQty.toLocaleString('en-IN')}` : ''}
                        {first.delivery_date ? ` · Due: ${first.delivery_date}` : ''}
                      </p>
                    </div>
                    <span
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-semibold shrink-0 ${
                        status === 'completed'
                          ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                          : status === 'delivered_by_seller'
                            ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800'
                            : 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800'
                      }`}
                    >
                      {status === 'completed'
                        ? 'Completed & Entered'
                        : status === 'delivered_by_seller'
                          ? isSeller
                            ? 'Sent to Buyer'
                            : 'Delivered — Confirm'
                          : 'Awaiting Delivery'}
                    </span>
                  </div>

                  {isSellerPricingMode ? (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-300 px-0.5">
                        <span className="font-semibold">
                          Enter Item Costs &amp; Generate Bill
                        </span>
                        <span className="text-slate-400">Rate or total per item</span>
                      </div>
                      <div className="space-y-2">
                        {items.map((item) => {
                          const draft = getItemDraft(item);
                          return (
                            <div
                              key={item.id}
                              className="rounded-xl border border-slate-200/90 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 p-3 space-y-2"
                            >
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                                  {item.product_name || item.title}
                                </span>
                                <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                                  {item.quantity !== null
                                    ? `${item.quantity} ${item.unit}`.trim()
                                    : 'Qty open'}
                                </span>
                              </div>
                              <div className="grid grid-cols-2 gap-2">
                                <div>
                                  <label
                                    htmlFor={`rate-${item.id}`}
                                    className="block text-[10px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                                  >
                                    Rate ({item.currency || 'INR'}
                                    {item.unit ? `/${item.unit}` : ''})
                                  </label>
                                  <input
                                    id={`rate-${item.id}`}
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    value={draft.unitPrice}
                                    onChange={(e) => updateItemUnitPrice(item, e.target.value)}
                                    placeholder="0.00"
                                    className="w-full min-h-[38px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-600"
                                  />
                                </div>
                                <div>
                                  <label
                                    htmlFor={`cost-${item.id}`}
                                    className="block text-[10px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                                  >
                                    Item Cost ({item.currency || 'INR'})
                                  </label>
                                  <input
                                    id={`cost-${item.id}`}
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    value={draft.totalAmount}
                                    onChange={(e) => updateItemTotalCost(item, e.target.value)}
                                    placeholder="0.00"
                                    className="w-full min-h-[38px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 text-xs font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-600"
                                  />
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div>
                        <label
                          htmlFor={`ref-${groupId}`}
                          className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                        >
                          Reference / PNR # (optional, can update anytime)
                        </label>
                        <input
                          id={`ref-${groupId}`}
                          type="text"
                          value={currentRef}
                          onChange={(e) =>
                            setRefDrafts((prev) => ({ ...prev, [groupId]: e.target.value }))
                          }
                          placeholder="e.g. PNR-48291 or LR-104"
                          className="w-full min-h-[38px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 text-xs font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-600"
                        />
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="divide-y divide-slate-100 dark:divide-slate-800 bg-slate-50/70 dark:bg-slate-800/40 rounded-xl px-3 py-1.5">
                        {items.map((item) => (
                          <div
                            key={item.id}
                            className="py-1.5 flex items-center justify-between gap-2 text-xs"
                          >
                            <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                              {item.product_name || item.title}
                            </span>
                            <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                              {item.quantity !== null ? `${item.quantity} ${item.unit}` : '—'}
                              {item.unit_price !== null
                                ? ` @ ${formatCurrency(item.unit_price, item.currency)}`
                                : ''}{' '}
                              · {formatCurrency(item.total_amount, item.currency)}
                            </span>
                          </div>
                        ))}
                      </div>

                      {/* Reference / PNR display & later update support */}
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs px-0.5">
                        {editingRefGroupId === groupId ? (
                          <div className="flex items-center gap-2 w-full">
                            <input
                              type="text"
                              aria-label="Order reference or PNR number"
                              value={currentRef}
                              onChange={(e) =>
                                setRefDrafts((prev) => ({ ...prev, [groupId]: e.target.value }))
                              }
                              placeholder="Enter PNR or Reference #"
                              className="flex-1 min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 text-xs font-mono text-slate-900 dark:text-slate-100"
                            />
                            <button
                              type="button"
                              disabled={isSavingBill}
                              onClick={() => void handleUpdateReferenceNumber(groupId, currentRef)}
                              className="min-h-[34px] px-3 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingRefGroupId(null)}
                              className="min-h-[34px] px-2 text-[11px] text-slate-500"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <>
                            <span className="text-[11px] text-slate-500 dark:text-slate-400">
                              Ref / PNR:{' '}
                              <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                                {first.reference_number || 'Not linked'}
                              </span>
                            </span>
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => {
                                  setRefDrafts((prev) => ({
                                    ...prev,
                                    [groupId]: first.reference_number || '',
                                  }));
                                  setEditingRefGroupId(groupId);
                                }}
                                className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                              >
                                {first.reference_number ? 'Update Ref/PNR' : 'Link Ref/PNR'}
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </>
                  )}

                  {/* Auto-Generated Bill / Delivery Receipt Strip */}
                  <div className="w-full min-w-0 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-900 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold text-emerald-800 dark:text-emerald-300 inline-flex items-center gap-1">
                        <ReceiptText className="w-3.5 h-3.5 shrink-0" />
                        {isFinishedDelivery
                          ? 'Delivery Receipt'
                          : first.bill_generated_at
                            ? 'Generated Order Bill'
                            : 'Calculated Order Total'}
                      </p>
                      <p className="text-base font-bold font-mono tabular-nums text-emerald-950 dark:text-emerald-100">
                        {displayTotal > 0
                          ? formatCurrency(displayTotal, first.currency)
                          : 'Enter item costs'}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {hasGeneratedBill && (
                        <button
                          type="button"
                          disabled={exportingGroupId === groupId}
                          onClick={() => void handleDownloadOrderBillPdf(groupId, items, first)}
                          className="min-h-[34px] px-2.5 rounded-lg border border-emerald-300 dark:border-emerald-800 bg-white dark:bg-slate-900 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300 inline-flex items-center gap-1 hover:bg-emerald-50"
                        >
                          <FileDown className="w-3.5 h-3.5" />
                          {exportingGroupId === groupId ? 'PDF...' : 'Bill PDF'}
                        </button>
                      )}
                      {callIdSet.has(first.call_id) && (
                        <button
                          type="button"
                          onClick={() => onSelectCall(first.call_id)}
                          className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                        >
                          View Call Bill
                        </button>
                      )}
                    </div>
                  </div>

                  {isSellerPricingMode && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={isSavingBill || isBusy}
                        onClick={() =>
                          void handleSaveSellerBill(groupId, items, first.reference_number || '')
                        }
                        className="h-11 rounded-xl border border-emerald-600 dark:border-emerald-500 bg-white dark:bg-slate-900 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                      >
                        <ReceiptText className="w-4 h-4 shrink-0" />
                        {isSavingBill ? 'Generating...' : 'Save & Generate Bill'}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy || isSavingBill}
                        onClick={() =>
                          void handleSellerFinish(groupId, items, first.reference_number || '')
                        }
                        className="h-11 rounded-xl bg-gradient-to-r from-[#10B981] to-[#0D9488] hover:from-[#059669] hover:to-[#0F766E] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 shadow-xs disabled:opacity-50"
                      >
                        <Truck className="w-4 h-4 shrink-0" />
                        {isBusy ? 'Sending...' : 'Finish Service — Notify Buyer'}
                      </button>
                    </div>
                  )}

                  {isBuyer && status === 'delivered_by_seller' && canEdit && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleBuyerFinish(groupId)}
                      className="w-full h-11 rounded-xl bg-gradient-to-r from-[#10B981] to-[#0D9488] hover:from-[#059669] hover:to-[#0F766E] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 shadow-xs disabled:opacity-50"
                    >
                      <PackageCheck className="w-4 h-4" />
                      {isBusy ? 'Confirming...' : 'Finish — Confirm Delivery & Payment'}
                    </button>
                  )}

                  {/* Inline Last Call & Agreement File Attachment inside Finished Delivery */}
                  {isFinishedDelivery && (
                    <div className="w-full min-w-0 overflow-hidden rounded-xl border border-slate-200/90 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/40 p-3 space-y-2.5">
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <div className="min-w-0 flex-1">
                          <p className="text-[11px] font-semibold text-slate-800 dark:text-slate-200 truncate">
                            Call Record &amp; Agreement Proof
                          </p>
                          {lastRelevantCall ? (
                            <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                              Last call: {getCallPartnerName(lastRelevantCall, userId)} ·{' '}
                              {formatDateTime(lastRelevantCall.started_at)}
                            </p>
                          ) : (
                            <p className="text-[10px] text-slate-500 dark:text-slate-400">
                              No call session recorded yet for this delivery.
                            </p>
                          )}
                        </div>
                        {canEdit && lastRelevantCall && !isLastCallLinked && (
                          <button
                            type="button"
                            disabled={attachingCallId === lastRelevantCall.id}
                            onClick={() => void handleAttachLastCall(lastRelevantCall.id)}
                            className="min-h-[30px] px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 disabled:opacity-50"
                          >
                            <Link2 className="w-3 h-3" />
                            {attachingCallId === lastRelevantCall.id ? 'Attaching...' : 'Attach Last Call'}
                          </button>
                        )}
                        {lastRelevantCall && isLastCallLinked && (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold shrink-0">
                            Call Linked
                          </span>
                        )}
                      </div>

                      {lastRelevantCall && (
                        <CallRecordingProofControls
                          call={lastRelevantCall}
                          currentUserId={userId}
                          user={user}
                          actor={actor}
                          canEdit={canEdit}
                          compact
                          onSaved={onWorkspaceRefresh}
                        />
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">Projects</h2>
        {canEdit && (
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="min-h-[40px] px-4 rounded-xl bg-gradient-to-r from-[#10B981] to-[#0D9488] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs"
          >
            <Plus className="w-4 h-4" />
            Create Project
          </button>
        )}
      </div>

      {errorMsg && (
        <p
          role="alert"
          className="text-xs text-red-700 bg-red-50 dark:bg-red-950/50 dark:text-red-300 border border-red-200 dark:border-red-900 rounded-xl px-3 py-2"
        >
          {errorMsg}
        </p>
      )}

      {showCreate && (
        <form
          onSubmit={handleCreateProject}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 shadow-xs"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">New Project</h3>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              aria-label="Close new project form"
              className="p-1 text-slate-400 hover:text-slate-700"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <input
            type="text"
            required
            aria-label="Project name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Project name (e.g. Ravi Rice Supply)"
            className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 text-sm text-slate-900 dark:text-slate-100"
          />
          <input
            type="text"
            aria-label="Project description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Description or target pricing notes"
            className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 text-sm text-slate-900 dark:text-slate-100"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="min-h-[40px] px-3 text-xs font-medium text-slate-600 dark:text-slate-400"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="min-h-[40px] px-4 rounded-xl bg-emerald-600 text-white text-xs font-semibold"
            >
              {creating ? 'Creating...' : 'Save Project'}
            </button>
          </div>
        </form>
      )}

      <div className="space-y-3">
        {projects.map((proj) => {
          const projRecords = records.filter((r) => r.project_id === proj.id);
          const pendingDeliveryCount = new Set(
            projRecords
              .filter(
                (r) =>
                  r.fulfillment_group_id &&
                  (r.fulfillment_status === 'awaiting_delivery' ||
                    r.fulfillment_status === 'delivered_by_seller')
              )
              .map((r) => r.fulfillment_group_id)
          ).size;

          return (
            <button
              key={proj.id}
              type="button"
              onClick={() => setSelectedProjectId(proj.id)}
              className="w-full min-w-0 overflow-hidden bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 rounded-2xl p-4 flex items-center justify-between gap-3 text-left shadow-xs transition-all"
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <div className="w-11 h-11 rounded-xl bg-amber-50 dark:bg-amber-950/50 text-amber-500 flex items-center justify-center shrink-0">
                  <Folder className="w-5 h-5 fill-amber-100 dark:fill-amber-900/40" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {proj.name}
                    </p>
                    {pendingDeliveryCount > 0 && (
                      <span className="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold shrink-0">
                        {pendingDeliveryCount} Active Order{pendingDeliveryCount > 1 ? 's' : ''}
                      </span>
                    )}
                  </div>
                  <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                    {projRecords.length} Records · {proj.status}
                  </p>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
            </button>
          );
        })}
      </div>
    </div>
  );
}
