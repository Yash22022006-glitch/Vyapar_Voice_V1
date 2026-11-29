import type { BusinessRecord, CallSession } from '../types';
import { getCallPartnerName } from './format';

export type TradeSide = 'purchase' | 'sale';

export interface TradeTransactionItem {
  id: string;
  productName: string;
  quantity: number | null;
  unit: string;
  unitPrice: number | null;
  totalAmount: number;
  currency: string;
}

export interface TradeTransactionEntry {
  id: string;
  callId: string;
  projectId: string | null;
  partyName: string;
  side: TradeSide;
  date: string;
  statusLabel: string;
  referenceNumber: string;
  totalAmount: number;
  currency: string;
  items: TradeTransactionItem[];
}

export interface ProductTradeSummary {
  key: string;
  productName: string;
  side: TradeSide;
  totalQuantity: number;
  unit: string;
  orderCount: number;
  totalAmount: number;
  currency: string;
}

export interface PartyTradeSummary {
  name: string;
  callsCount: number;
  purchasesAmount: number;
  salesAmount: number;
  ordersCount: number;
  latestCallId: string;
  latestActivityAt: string;
}

export interface TradeAnalyticsSummary {
  callsMadeCount: number;
  totalPurchases: number;
  totalSales: number;
  purchaseOrdersCount: number;
  salesOrdersCount: number;
  transactions: TradeTransactionEntry[];
  products: ProductTradeSummary[];
  parties: PartyTradeSummary[];
}

function isTransactedRecord(record: BusinessRecord): boolean {
  if (record.approval_status !== 'Approved') return false;
  if (typeof record.total_amount !== 'number' || !Number.isFinite(record.total_amount) || record.total_amount <= 0) {
    return false;
  }
  return Boolean(
    record.record_type === 'Order' ||
      record.fulfillment_group_id ||
      record.bill_generated_at ||
      record.seller_delivered_at ||
      record.buyer_confirmed_at
  );
}

function classifyRecordSide(
  record: BusinessRecord,
  call: CallSession | undefined,
  userId?: string
): { side: TradeSide; partyName: string } {
  const partnerFromCall = call ? getCallPartnerName(call, userId) : '';

  if (userId && record.seller_user_id === userId) {
    return {
      side: 'sale',
      partyName: record.buyer_name || partnerFromCall || 'Buyer',
    };
  }
  if (userId && record.buyer_user_id === userId) {
    return {
      side: 'purchase',
      partyName: record.seller_name || partnerFromCall || 'Seller',
    };
  }
  if (call && userId && call.caller_id !== userId && call.participant_user_id === userId) {
    return {
      side: 'sale',
      partyName: partnerFromCall || record.buyer_name || record.title || 'Buyer',
    };
  }
  return {
    side: 'purchase',
    partyName:
      partnerFromCall ||
      record.seller_name ||
      record.buyer_name ||
      record.title ||
      'Trade Partner',
  };
}

function getOrderStatusLabel(record: BusinessRecord, side: TradeSide): string {
  if (record.fulfillment_status === 'completed') {
    return 'Completed';
  }
  if (record.fulfillment_status === 'delivered_by_seller') {
    return side === 'sale' ? 'Delivered & Billed' : 'Delivered — Pending Receipt';
  }
  if (record.bill_generated_at) {
    return 'Billed';
  }
  return record.business_status || 'Ordered';
}

export function computeTradeAnalytics(
  calls: CallSession[],
  records: BusinessRecord[],
  userId?: string
): TradeAnalyticsSummary {
  const callsMade = calls.filter(
    (c) => c.call_status !== 'cancelled' && c.call_status !== 'scheduled'
  );
  const callById = new Map(calls.map((c) => [c.id, c]));

  const transactedRecords = records.filter(isTransactedRecord);

  // Group transacted items into distinct order/bill entries
  const txMap = new Map<string, TradeTransactionEntry>();

  for (const rec of transactedRecords) {
    const srcCall = callById.get(rec.call_id);
    const { side, partyName } = classifyRecordSide(rec, srcCall, userId);
    const groupKey = rec.fulfillment_group_id
      ? `${rec.fulfillment_group_id}:${side}`
      : `${rec.call_id}:${side}:${rec.id}`;
    const itemDate =
      rec.buyer_confirmed_at ||
      rec.seller_delivered_at ||
      rec.bill_generated_at ||
      rec.updated_at ||
      rec.created_at;

    const existing = txMap.get(groupKey);
    const lineItem: TradeTransactionItem = {
      id: rec.id,
      productName: rec.product_name || rec.title,
      quantity: rec.quantity,
      unit: rec.unit || '',
      unitPrice: rec.unit_price,
      totalAmount: rec.total_amount ?? 0,
      currency: rec.currency || 'INR',
    };

    if (existing) {
      existing.items.push(lineItem);
      existing.totalAmount = Math.round((existing.totalAmount + lineItem.totalAmount) * 100) / 100;
      if (!existing.referenceNumber && rec.reference_number) {
        existing.referenceNumber = rec.reference_number;
      }
      if (itemDate && (!existing.date || itemDate > existing.date)) {
        existing.date = itemDate;
      }
    } else {
      txMap.set(groupKey, {
        id: groupKey,
        callId: rec.call_id,
        projectId: rec.project_id,
        partyName,
        side,
        date: itemDate,
        statusLabel: getOrderStatusLabel(rec, side),
        referenceNumber: rec.reference_number || '',
        totalAmount: Math.round(lineItem.totalAmount * 100) / 100,
        currency: rec.currency || 'INR',
        items: [lineItem],
      });
    }
  }

  const transactions = Array.from(txMap.values()).sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
  );

  let totalPurchases = 0;
  let totalSales = 0;
  let purchaseOrdersCount = 0;
  let salesOrdersCount = 0;

  for (const tx of transactions) {
    if (tx.side === 'sale') {
      totalSales += tx.totalAmount;
      salesOrdersCount += 1;
    } else {
      totalPurchases += tx.totalAmount;
      purchaseOrdersCount += 1;
    }
  }
  totalPurchases = Math.round(totalPurchases * 100) / 100;
  totalSales = Math.round(totalSales * 100) / 100;

  // Specific products involved (distinct per product + side)
  const productMap = new Map<
    string,
    ProductTradeSummary & { txIds: Set<string> }
  >();

  for (const tx of transactions) {
    for (const item of tx.items) {
      const normalizedName = item.productName.trim() || 'Item';
      const pKey = `${normalizedName.toLowerCase()}::${tx.side}`;
      const existing = productMap.get(pKey);
      if (existing) {
        existing.totalAmount = Math.round((existing.totalAmount + item.totalAmount) * 100) / 100;
        if (item.quantity !== null && Number.isFinite(item.quantity)) {
          existing.totalQuantity = Math.round((existing.totalQuantity + item.quantity) * 100) / 100;
        }
        if (!existing.unit && item.unit) {
          existing.unit = item.unit;
        }
        existing.txIds.add(tx.id);
        existing.orderCount = existing.txIds.size;
      } else {
        productMap.set(pKey, {
          key: pKey,
          productName: normalizedName,
          side: tx.side,
          totalQuantity: item.quantity !== null && Number.isFinite(item.quantity) ? item.quantity : 0,
          unit: item.unit,
          orderCount: 1,
          totalAmount: Math.round(item.totalAmount * 100) / 100,
          currency: item.currency,
          txIds: new Set([tx.id]),
        });
      }
    }
  }

  const products: ProductTradeSummary[] = Array.from(productMap.values())
    .map(({ txIds: _txIds, ...rest }) => rest)
    .sort((a, b) => b.totalAmount - a.totalAmount);

  // Counterparty communication volume (calls made) + purchase/sale totals
  const partyMap = new Map<string, PartyTradeSummary>();

  const ensureParty = (rawName: string, callId: string, activityAt: string): PartyTradeSummary => {
    const cleanName = rawName.trim() || 'Trade Partner';
    const key = cleanName.toLowerCase();
    const existing = partyMap.get(key);
    if (existing) {
      if (activityAt && (!existing.latestActivityAt || activityAt > existing.latestActivityAt)) {
        existing.latestActivityAt = activityAt;
        if (callId && !callId.startsWith('order-') && !callId.startsWith('import-')) {
          existing.latestCallId = callId;
        }
      }
      return existing;
    }
    const created: PartyTradeSummary = {
      name: cleanName,
      callsCount: 0,
      purchasesAmount: 0,
      salesAmount: 0,
      ordersCount: 0,
      latestCallId: callId,
      latestActivityAt: activityAt,
    };
    partyMap.set(key, created);
    return created;
  };

  for (const call of callsMade) {
    const partner = getCallPartnerName(call, userId);
    const entry = ensureParty(partner, call.id, call.started_at);
    entry.callsCount += 1;
  }

  for (const tx of transactions) {
    const entry = ensureParty(tx.partyName, tx.callId, tx.date);
    entry.ordersCount += 1;
    if (tx.side === 'sale') {
      entry.salesAmount = Math.round((entry.salesAmount + tx.totalAmount) * 100) / 100;
    } else {
      entry.purchasesAmount = Math.round((entry.purchasesAmount + tx.totalAmount) * 100) / 100;
    }
  }

  const parties = Array.from(partyMap.values()).sort(
    (a, b) =>
      b.purchasesAmount + b.salesAmount - (a.purchasesAmount + a.salesAmount) ||
      b.callsCount - a.callsCount
  );

  return {
    callsMadeCount: callsMade.length,
    totalPurchases,
    totalSales,
    purchaseOrdersCount,
    salesOrdersCount,
    transactions,
    products,
    parties,
  };
}
