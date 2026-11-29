import type { User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { apiFetch } from './api';
import type {
  ActionItem,
  ApprovalHistoryEntry,
  ApprovalStatus,
  AuditLogEntry,
  AvailableUserSummary,
  BusinessRecord,
  BusinessStatus,
  CallDetailsResponse,
  CallSession,
  CallStatus,
  CallSummary,
  CallTranscriptSegment,
  Contact,
  DocumentTemplate,
  FulfillmentStatus,
  Project,
  ProjectCallLink,
  RateLimitSnapshot,
  StructuredSummary,
  SupportedLanguage,
  TeamMember,
  TradeNotification,
  UsageMetrics,
  UserPreferences,
  UserProfile,
  UserRole,
  WorkspaceBootstrap,
  WorkspaceOrg,
} from '../types';

export interface FirestoreWorkspaceDoc extends WorkspaceOrg {
  ownerUid: string;
  personaId: string;
  personaName: string;
  personaEmail: string;
  personaPhone: string;
  personaLanguage: SupportedLanguage;
  personaAvatar: string;
}

export interface WorkspaceSnapshotData {
  profile: UserProfile & { activeWorkspaceId: string; seeded: boolean };
  workspaces: FirestoreWorkspaceDoc[];
  teamMembers: TeamMember[];
  contacts: Contact[];
  projects: Project[];
  calls: CallSession[];
  transcripts: CallTranscriptSegment[];
  summaries: CallSummary[];
  records: BusinessRecord[];
  projectCallLinks: ProjectCallLink[];
  actionItems: ActionItem[];
  notifications: TradeNotification[];
  templates: DocumentTemplate[];
  auditLogs: AuditLogEntry[];
}

const VALID_LANGS = new Set<SupportedLanguage>(['en', 'ta', 'hi']);
const VALID_ROLES = new Set<UserRole>(['Owner', 'Manager', 'Operator', 'Viewer']);

function clampStr(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function clampKeepSpace(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.slice(0, maxLen);
}

function sanitizeId(raw: string, fallback = 'id'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return cleaned.length > 0 ? cleaned : fallback;
}

function scopedId(uid: string, rawId: string): string {
  const prefix = sanitizeId(uid, 'u').slice(0, 12);
  const suffix = sanitizeId(rawId, 'doc');
  return `${prefix}_${suffix}`.slice(0, 128);
}

function validLang(val: unknown, fallback: SupportedLanguage = 'en'): SupportedLanguage {
  return typeof val === 'string' && VALID_LANGS.has(val as SupportedLanguage)
    ? (val as SupportedLanguage)
    : fallback;
}

function validRole(val: unknown, fallback: UserRole = 'Operator'): UserRole {
  return typeof val === 'string' && VALID_ROLES.has(val as UserRole) ? (val as UserRole) : fallback;
}

function makeClientId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  const ts = Date.now().toString(36);
  return sanitizeId(`${prefix}-${ts}-${rand}`);
}

function makeRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 6; i++) {
    suffix += chars[Math.floor(Math.random() * chars.length)];
  }
  return `VV-${suffix}`;
}

function tsToIso(ts: unknown, fallback?: unknown): string {
  if (ts && typeof ts === 'object' && 'toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
    try {
      return (ts as { toDate: () => Date }).toDate().toISOString();
    } catch {
      // fall through
    }
  }
  if (typeof fallback === 'string' && fallback) return fallback;
  return new Date().toISOString();
}

function roundMoney(v: number): number {
  return Math.round(v * 100) / 100;
}

function sanitizePreferences(prefs?: Partial<UserPreferences>): UserPreferences {
  return {
    preserve_numbers: prefs?.preserve_numbers ?? true,
    auto_speak: prefs?.auto_speak ?? true,
    default_consent: prefs?.default_consent ?? true,
    approval_reminders: prefs?.approval_reminders ?? true,
    theme: prefs?.theme === 'dark' ? 'dark' : 'light',
    push_notifications: prefs?.push_notifications ?? false,
  };
}

function sanitizeStructuredSummary(raw?: Partial<StructuredSummary> | null): StructuredSummary {
  const cleanList = (arr: unknown): string[] =>
    Array.isArray(arr)
      ? arr
          .map((x) => clampStr(typeof x === 'string' ? x : String(x ?? ''), 500))
          .filter(Boolean)
          .slice(0, 30)
      : [];
  return {
    main_purpose: clampStr(raw?.main_purpose ?? '', 1000),
    discussion_points: cleanList(raw?.discussion_points),
    agreements: cleanList(raw?.agreements),
    pending_questions: cleanList(raw?.pending_questions),
    conflicts_or_uncertainties: cleanList(raw?.conflicts_or_uncertainties),
  };
}

interface BatchWriteOp {
  ref: ReturnType<typeof doc>;
  data: Record<string, unknown>;
}

async function commitInChunks(ops: BatchWriteOp[], chunkSize = 5, pathLabel = 'batch'): Promise<void> {
  for (let i = 0; i < ops.length; i += chunkSize) {
    const slice = ops.slice(i, i + chunkSize);
    const batch = writeBatch(db);
    for (const op of slice) {
      batch.set(op.ref, op.data);
    }
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, pathLabel);
    }
  }
}

function buildAuditDoc(params: {
  id?: string;
  ownerUid: string;
  workspaceId: string;
  actorName: string;
  actorRole: UserRole;
  action: string;
  resourceType: string;
  resourceId: string;
  details: string;
}): BatchWriteOp {
  const id = sanitizeId(params.id || makeClientId('audit'));
  return {
    ref: doc(db, 'auditLogs', id),
    data: {
      id,
      ownerUid: params.ownerUid,
      workspaceId: params.workspaceId,
      timestamp: new Date().toISOString().slice(0, 64),
      actorName: clampStr(params.actorName || 'User', 120) || 'User',
      actorRole: validRole(params.actorRole, 'Owner'),
      action: clampStr(params.action, 100) || 'event',
      resourceType: clampStr(params.resourceType, 80) || 'Resource',
      resourceId: clampStr(params.resourceId, 128) || id,
      details: clampStr(params.details, 600),
      createdAt: serverTimestamp(),
    },
  };
}

export async function ensureUserSeededInFirestore(fbUser: FirebaseUser): Promise<void> {
  const uid = fbUser.uid;
  const userRef = doc(db, 'users', uid);

  let existingSnap;
  try {
    existingSnap = await getDoc(userRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users/${uid}`);
  }

  if (existingSnap.exists() && existingSnap.data()?.seeded === true) {
    return;
  }

  let seedData: {
    users: UserProfile[];
    workspaces: WorkspaceOrg[];
    team_members: TeamMember[];
    contacts: Contact[];
    projects: Project[];
    calls: CallSession[];
    call_transcripts: CallTranscriptSegment[];
    call_summaries: CallSummary[];
    business_records: BusinessRecord[];
    project_call_links: ProjectCallLink[];
    action_items: ActionItem[];
    notifications: TradeNotification[];
    templates: DocumentTemplate[];
    audit_logs: AuditLogEntry[];
  } | null = null;

  try {
    const res = await fetch('/api/migration-seed');
    if (res.ok) {
      seedData = await res.json();
    }
  } catch {
    // Fall back to minimal default workspace if offline
  }

  const users = seedData?.users ?? [];
  const workspaces = seedData?.workspaces ?? [];
  const primarySeedUser = users[0];
  const primarySeedWs = workspaces[0];

  const defaultWsId = primarySeedWs ? scopedId(uid, primarySeedWs.id) : scopedId(uid, 'ws-main');

  try {
    await setDoc(userRef, {
      uid,
      name: clampStr(primarySeedUser?.name || fbUser.displayName || 'Merchant', 120) || 'Merchant',
      email: clampStr(fbUser.email || primarySeedUser?.email || '', 200),
      phone: clampStr(primarySeedUser?.phone || '', 40),
      businessName: clampStr(
        primarySeedUser?.business_name || primarySeedWs?.name || 'VyaparVoice Business',
        160
      ),
      preferredLanguage: validLang(primarySeedUser?.preferred_language, 'en'),
      avatarUrl: clampStr(primarySeedUser?.avatar_url || fbUser.photoURL || '', 500),
      activeWorkspaceId: defaultWsId,
      preferences: sanitizePreferences(primarySeedUser?.preferences),
      seeded: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
  }

  // Step 1: Commit Workspaces FIRST (required by workspaceOwnedByCaller rules)
  const wsOps: BatchWriteOp[] = [];
  if (workspaces.length > 0) {
    for (const ws of workspaces) {
      const persona = users.find((u) => u.id === ws.owner_id) ?? primarySeedUser;
      const wsId = scopedId(uid, ws.id);
      wsOps.push({
        ref: doc(db, 'workspaces', wsId),
        data: {
          id: wsId,
          ownerUid: uid,
          name: clampStr(ws.name, 160) || 'Workspace',
          businessType: clampStr(ws.business_type, 120),
          gstNumber: clampStr(ws.gst_number, 40),
          address: clampStr(ws.address, 300),
          currency: clampStr(ws.currency || 'INR', 10) || 'INR',
          personaId: persona ? scopedId(uid, persona.id) : uid,
          personaName: clampStr(persona?.name || fbUser.displayName || 'Merchant', 120),
          personaEmail: clampStr(persona?.email || fbUser.email || '', 200),
          personaPhone: clampStr(persona?.phone || '', 40),
          personaLanguage: validLang(persona?.preferred_language, 'en'),
          personaAvatar: clampStr(persona?.avatar_url || fbUser.photoURL || '', 500),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    }
  } else {
    wsOps.push({
      ref: doc(db, 'workspaces', defaultWsId),
      data: {
        id: defaultWsId,
        ownerUid: uid,
        name: clampStr(fbUser.displayName ? `${fbUser.displayName}'s Trade` : 'VyaparVoice Trade', 160),
        businessType: 'Wholesale Trade',
        gstNumber: '',
        address: '',
        currency: 'INR',
        personaId: uid,
        personaName: clampStr(fbUser.displayName || 'Merchant', 120) || 'Merchant',
        personaEmail: clampStr(fbUser.email || '', 200),
        personaPhone: '',
        personaLanguage: 'en',
        personaAvatar: clampStr(fbUser.photoURL || '', 500),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }
  await commitInChunks(wsOps, 5, 'workspaces');

  if (!seedData) {
    // Minimal member + template for fallback offline init
    await commitInChunks(
      [
        {
          ref: doc(db, 'teamMembers', scopedId(uid, 'mem-owner')),
          data: {
            id: scopedId(uid, 'mem-owner'),
            ownerUid: uid,
            workspaceId: defaultWsId,
            name: clampStr(fbUser.displayName || 'Owner', 120) || 'Owner',
            email: clampStr(fbUser.email || 'owner@vyaparvoice.in', 200) || 'owner@vyaparvoice.in',
            phone: '',
            role: 'Owner',
            preferredLanguage: 'en',
            status: 'Active',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        },
        {
          ref: doc(db, 'templates', scopedId(uid, 'tpl-default')),
          data: {
            id: scopedId(uid, 'tpl-default'),
            ownerUid: uid,
            workspaceId: defaultWsId,
            name: 'Standard GST Tax Invoice',
            docType: 'Invoice',
            companyHeader: 'VyaparVoice Trade',
            taxIdGst: '',
            billingAddress: '',
            footerNotes: 'Thank you for your business.',
            termsAndConditions: 'Payment due as agreed.',
            accentColor: '#0D9488',
            showTaxColumn: true,
            taxRatePercent: 5,
            isDefault: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        },
      ],
      5,
      'seed-fallback'
    );
    try {
      await updateDoc(userRef, { seeded: true, updatedAt: serverTimestamp() });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
    }
    return;
  }

  const mapWs = (rawWs?: string | null) =>
    rawWs ? scopedId(uid, rawWs) : defaultWsId;

  // Step 2: Commit Calls (must exist before callTranscripts and callSummaries)
  const callOps: BatchWriteOp[] = seedData.calls.map((c) => {
    const id = scopedId(uid, c.id);
    return {
      ref: doc(db, 'calls', id),
      data: {
        id,
        ownerUid: uid,
        participantUid: '',
        workspaceId: mapWs(c.workspace_id),
        participantWorkspaceId: c.participant_workspace_id ? scopedId(uid, c.participant_workspace_id) : '',
        callerId: c.caller_id ? scopedId(uid, c.caller_id) : '',
        callerName: clampStr(c.caller_name || '', 120),
        participantUserId: c.participant_user_id ? scopedId(uid, c.participant_user_id) : '',
        contactId: c.contact_id ? scopedId(uid, c.contact_id) : '',
        contactName: clampStr(c.contact_name || 'Partner', 120) || 'Partner',
        contactPhone: clampStr(c.contact_phone || '', 40),
        contactBusiness: clampStr(c.contact_business || '', 160),
        roomCode: sanitizeId(c.room_code || makeRoomCode()).slice(0, 32),
        startedAt: clampStr(c.started_at || new Date().toISOString(), 64),
        endedAt: clampStr(c.ended_at || '', 64),
        scheduledAt: clampStr(c.scheduled_at || '', 64),
        reminderMinutes: typeof c.reminder_minutes === 'number' ? Math.max(0, Math.min(10080, c.reminder_minutes)) : 15,
        durationSeconds: Math.max(0, Math.min(86400, Math.round(c.duration_seconds || 0))),
        callStatus: c.call_status || 'completed',
        sourceLanguage: validLang(c.source_language, 'en'),
        targetLanguage: validLang(c.target_language, 'en'),
        autoDetectLanguage: Boolean(c.auto_detect_language),
        consentTranscription: Boolean(c.consent_transcription),
        projectId: c.project_id ? scopedId(uid, c.project_id) : '',
        topic: clampStr(c.topic || '', 300),
        // Preserve original local recording URL so seeded files in /data/recordings continue playing
        recordingUrl: clampStr(c.recording_url || '', 300),
        recordingDurationSeconds: Math.max(0, Math.min(86400, Math.round(c.recording_duration_seconds || 0))),
        participantRecordingUrl: clampStr(c.participant_recording_url || '', 300),
        participantRecordingDurationSeconds: Math.max(0, Math.min(86400, Math.round(c.participant_recording_duration_seconds || 0))),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    };
  });
  await commitInChunks(callOps, 5, 'calls');

  // Step 3: Commit remaining child collections cleanly in chunks of 5
  const childOps: BatchWriteOp[] = [];

  for (const m of seedData.team_members) {
    const id = scopedId(uid, m.id);
    childOps.push({
      ref: doc(db, 'teamMembers', id),
      data: {
        id,
        ownerUid: uid,
        workspaceId: mapWs(m.workspace_id),
        name: clampStr(m.name, 120) || 'Member',
        email: clampStr(m.email, 200) || 'team@vyaparvoice.in',
        phone: clampStr(m.phone, 40),
        role: validRole(m.role, 'Operator'),
        preferredLanguage: validLang(m.preferred_language, 'en'),
        status: m.status === 'Invited' ? 'Invited' : 'Active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  for (const ct of seedData.contacts) {
    const id = scopedId(uid, ct.id);
    childOps.push({
      ref: doc(db, 'contacts', id),
      data: {
        id,
        ownerUid: uid,
        workspaceId: mapWs(ct.workspace_id),
        userId: ct.user_id ? scopedId(uid, ct.user_id) : '',
        linkedUserId: ct.linked_user_id ? scopedId(uid, ct.linked_user_id) : '',
        name: clampStr(ct.name, 120) || 'Contact',
        phoneNumber: clampStr(ct.phone_number || '+91 00000 00000', 40) || '+91 00000 00000',
        businessName: clampStr(ct.business_name, 160),
        preferredLanguage: validLang(ct.preferred_language, 'en'),
        notes: clampStr(ct.notes, 1000),
        avatarUrl: clampStr(ct.avatar_url || '', 500),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  for (const p of seedData.projects) {
    const id = scopedId(uid, p.id);
    childOps.push({
      ref: doc(db, 'projects', id),
      data: {
        id,
        ownerUid: uid,
        workspaceId: mapWs(p.workspace_id),
        userId: p.user_id ? scopedId(uid, p.user_id) : '',
        name: clampStr(p.name, 160) || 'Project',
        description: clampStr(p.description, 1000),
        status: p.status === 'On Hold' || p.status === 'Completed' ? p.status : 'Active',
        notes: clampKeepSpace(p.notes || '', 2000),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  for (const tr of seedData.call_transcripts) {
    const id = scopedId(uid, tr.id);
    childOps.push({
      ref: doc(db, 'callTranscripts', id),
      data: {
        id,
        ownerUid: uid,
        participantUid: '',
        callId: scopedId(uid, tr.call_id),
        speakerRole: tr.speaker_role === 'participant' ? 'participant' : 'caller',
        speakerName: clampStr(tr.speaker_name || 'Speaker', 120) || 'Speaker',
        sourceLanguage: validLang(tr.source_language, 'en'),
        targetLanguage: validLang(tr.target_language, 'en'),
        detectedLanguage: tr.detected_language ? validLang(tr.detected_language) : '',
        transcriptText: clampKeepSpace(tr.transcript_text || '', 5000),
        translatedText: clampKeepSpace(tr.translated_text || '', 5000),
        timestampSeconds: Math.max(0, Math.min(86400, Math.round(tr.timestamp_seconds || 0))),
        latencyMs: Math.max(0, Math.min(120000, Math.round(tr.latency_ms || 0))),
        createdAt: serverTimestamp(),
      },
    });
  }

  for (const s of seedData.call_summaries) {
    const id = scopedId(uid, s.id);
    childOps.push({
      ref: doc(db, 'callSummaries', id),
      data: {
        id,
        ownerUid: uid,
        participantUid: '',
        callId: scopedId(uid, s.call_id),
        summaryText: clampKeepSpace(s.summary_text || '', 6000),
        structuredSummary: sanitizeStructuredSummary(s.structured_summary),
        approvalStatus: s.approval_status || 'AI Draft',
        approvedBy: clampStr(s.approved_by || '', 120),
        approvedAt: clampStr(s.approved_at || '', 64),
        revisionHistory: Array.isArray(s.revision_history)
          ? s.revision_history.slice(0, 50).map((r) => ({
              timestamp: String(r.timestamp || ''),
              actor: String(r.actor || ''),
              from_status: r.from_status ?? null,
              to_status: r.to_status,
              note: String(r.note || ''),
            }))
          : [],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  for (const r of seedData.business_records) {
    const id = scopedId(uid, r.id);
    childOps.push({
      ref: doc(db, 'orders', id),
      data: {
        id,
        ownerUid: uid,
        participantUid: '',
        workspaceId: mapWs(r.workspace_id),
        userId: r.user_id ? scopedId(uid, r.user_id) : '',
        callId: scopedId(uid, r.call_id),
        projectId: r.project_id ? scopedId(uid, r.project_id) : '',
        recordType: r.record_type || 'Order',
        title: clampStr(r.title || r.product_name || 'Trade Record', 200) || 'Trade Record',
        productName: clampStr(r.product_name || '', 200),
        productSpecifications: clampStr(r.product_specifications || '', 500),
        quantity: typeof r.quantity === 'number' && r.quantity >= 0 ? r.quantity : null,
        unit: clampStr(r.unit || '', 40),
        unitPrice: typeof r.unit_price === 'number' && r.unit_price >= 0 ? r.unit_price : null,
        currency: clampStr(r.currency || 'INR', 10) || 'INR',
        totalAmount: typeof r.total_amount === 'number' && r.total_amount >= 0 ? r.total_amount : null,
        deliveryDate: clampStr(r.delivery_date || '', 80),
        paymentTerms: clampStr(r.payment_terms || '', 200),
        businessStatus: r.business_status || 'Discussed',
        approvalStatus: r.approval_status || 'AI Draft',
        uncertaintyNotes: clampStr(r.uncertainty_notes || '', 1000),
        fulfillmentGroupId: r.fulfillment_group_id ? scopedId(uid, r.fulfillment_group_id) : '',
        fulfillmentStatus: clampStr(r.fulfillment_status || '', 40),
        buyerUserId: r.buyer_user_id ? scopedId(uid, r.buyer_user_id) : '',
        buyerName: clampStr(r.buyer_name || '', 120),
        sellerUserId: r.seller_user_id ? scopedId(uid, r.seller_user_id) : '',
        sellerName: clampStr(r.seller_name || '', 120),
        sellerDeliveredAt: clampStr(r.seller_delivered_at || '', 64),
        buyerConfirmedAt: clampStr(r.buyer_confirmed_at || '', 64),
        referenceNumber: clampStr(r.reference_number || '', 120),
        billGeneratedAt: clampStr(r.bill_generated_at || '', 64),
        sellerPricedAt: clampStr(r.seller_priced_at || '', 64),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  for (const l of seedData.project_call_links) {
    const id = scopedId(uid, l.id);
    childOps.push({
      ref: doc(db, 'projectCallLinks', id),
      data: {
        id,
        ownerUid: uid,
        workspaceId: defaultWsId,
        projectId: scopedId(uid, l.project_id),
        callId: scopedId(uid, l.call_id),
        createdAt: serverTimestamp(),
      },
    });
  }

  for (const a of seedData.action_items) {
    const id = scopedId(uid, a.id);
    childOps.push({
      ref: doc(db, 'actionItems', id),
      data: {
        id,
        ownerUid: uid,
        workspaceId: mapWs(a.workspace_id),
        callId: scopedId(uid, a.call_id),
        projectId: a.project_id ? scopedId(uid, a.project_id) : '',
        title: clampStr(a.title, 240) || 'Action item',
        description: clampStr(a.description, 1000),
        assignedTo: clampStr(a.assigned_to, 120),
        dueDate: clampStr(a.due_date, 80),
        status: a.status === 'Done' ? 'Done' : 'Open',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  for (const n of seedData.notifications ?? []) {
    const id = scopedId(uid, n.id);
    childOps.push({
      ref: doc(db, 'notifications', id),
      data: {
        id,
        ownerUid: uid,
        workspaceId: mapWs(n.workspace_id),
        userId: n.user_id ? scopedId(uid, n.user_id) : '',
        type: n.type || 'order_to_deliver',
        title: clampStr(n.title, 200) || 'Order Alert',
        message: clampStr(n.message, 1000),
        fulfillmentGroupId: n.fulfillment_group_id ? scopedId(uid, n.fulfillment_group_id) : '',
        projectId: n.project_id ? scopedId(uid, n.project_id) : '',
        callId: n.call_id ? scopedId(uid, n.call_id) : '',
        read: Boolean(n.read),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  for (const t of seedData.templates) {
    const id = scopedId(uid, t.id);
    childOps.push({
      ref: doc(db, 'templates', id),
      data: {
        id,
        ownerUid: uid,
        workspaceId: mapWs(t.workspace_id),
        name: clampStr(t.name, 160) || 'Invoice Template',
        docType: t.doc_type === 'Purchase Order' || t.doc_type === 'Quotation' ? t.doc_type : 'Invoice',
        companyHeader: clampStr(t.company_header, 160),
        taxIdGst: clampStr(t.tax_id_gst, 40),
        billingAddress: clampStr(t.billing_address, 300),
        footerNotes: clampStr(t.footer_notes, 500),
        termsAndConditions: clampStr(t.terms_and_conditions, 500),
        accentColor: clampStr(t.accent_color || '#0D9488', 24),
        showTaxColumn: Boolean(t.show_tax_column),
        taxRatePercent: typeof t.tax_rate_percent === 'number' ? Math.max(0, Math.min(40, t.tax_rate_percent)) : 5,
        isDefault: Boolean(t.is_default),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  for (const log of seedData.audit_logs.slice(0, 40)) {
    const id = scopedId(uid, log.id);
    childOps.push({
      ref: doc(db, 'auditLogs', id),
      data: {
        id,
        ownerUid: uid,
        workspaceId: mapWs(log.workspace_id),
        timestamp: clampStr(log.timestamp || new Date().toISOString(), 64),
        actorName: clampStr(log.actor_name || 'User', 120) || 'User',
        actorRole: validRole(log.actor_role, 'Owner'),
        action: clampStr(log.action || 'event', 100) || 'event',
        resourceType: clampStr(log.resource_type || 'Resource', 80) || 'Resource',
        resourceId: clampStr(log.resource_id ? scopedId(uid, log.resource_id) : id, 128),
        details: clampStr(log.details, 600),
        createdAt: serverTimestamp(),
      },
    });
  }

  await commitInChunks(childOps, 5, 'seed-children');

  try {
    await updateDoc(userRef, {
      seeded: true,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
  }
}

export function subscribeWorkspaceData(
  uid: string,
  onUpdate: (data: WorkspaceSnapshotData) => void
): Unsubscribe {
  const state: WorkspaceSnapshotData = {
    profile: {
      id: uid,
      name: 'Merchant',
      email: '',
      phone: '',
      business_name: 'VyaparVoice',
      preferred_language: 'en',
      avatar_url: '',
      preferences: sanitizePreferences(),
      created_at: new Date().toISOString(),
      activeWorkspaceId: '',
      seeded: false,
    },
    workspaces: [],
    teamMembers: [],
    contacts: [],
    projects: [],
    calls: [],
    transcripts: [],
    summaries: [],
    records: [],
    projectCallLinks: [],
    actionItems: [],
    notifications: [],
    templates: [],
    auditLogs: [],
  };

  let ownedCalls: CallSession[] = [];
  let partCalls: CallSession[] = [];
  let ownedTranscripts: CallTranscriptSegment[] = [];
  let partTranscripts: CallTranscriptSegment[] = [];
  let ownedSummaries: CallSummary[] = [];
  let partSummaries: CallSummary[] = [];
  let ownedOrders: BusinessRecord[] = [];
  let partOrders: BusinessRecord[] = [];

  const mergeById = <T extends { id: string }>(a: T[], b: T[]): T[] => {
    const map = new Map<string, T>();
    for (const item of a) map.set(item.id, item);
    for (const item of b) if (!map.has(item.id)) map.set(item.id, item);
    return Array.from(map.values());
  };

  let emitScheduled = false;
  const scheduleEmit = () => {
    if (emitScheduled) return;
    emitScheduled = true;
    queueMicrotask(() => {
      emitScheduled = false;
      state.calls = mergeById(ownedCalls, partCalls).sort(
        (a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime()
      );
      state.transcripts = mergeById(ownedTranscripts, partTranscripts).sort(
        (a, b) => a.timestamp_seconds - b.timestamp_seconds
      );
      state.summaries = mergeById(ownedSummaries, partSummaries);
      state.records = mergeById(ownedOrders, partOrders).sort(
        (a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
      );
      onUpdate({ ...state });
    });
  };

  const mapCall = (d: Record<string, unknown>): CallSession => ({
    id: String(d.id || ''),
    caller_id: String(d.callerId || ''),
    caller_name: String(d.callerName || ''),
    workspace_id: String(d.workspaceId || ''),
    participant_user_id: d.participantUserId ? String(d.participantUserId) : null,
    participant_workspace_id: d.participantWorkspaceId ? String(d.participantWorkspaceId) : null,
    contact_id: d.contactId ? String(d.contactId) : null,
    contact_name: String(d.contactName || ''),
    contact_phone: String(d.contactPhone || ''),
    contact_business: String(d.contactBusiness || ''),
    room_code: String(d.roomCode || ''),
    started_at: String(d.startedAt || new Date().toISOString()),
    ended_at: d.endedAt ? String(d.endedAt) : null,
    scheduled_at: d.scheduledAt ? String(d.scheduledAt) : null,
    reminder_minutes: typeof d.reminderMinutes === 'number' ? d.reminderMinutes : 15,
    duration_seconds: typeof d.durationSeconds === 'number' ? d.durationSeconds : 0,
    call_status: (d.callStatus as CallStatus) || 'completed',
    source_language: validLang(d.sourceLanguage, 'en'),
    target_language: validLang(d.targetLanguage, 'en'),
    auto_detect_language: Boolean(d.autoDetectLanguage),
    consent_transcription: Boolean(d.consentTranscription),
    project_id: d.projectId ? String(d.projectId) : null,
    topic: d.topic ? String(d.topic) : '',
    recording_url: d.recordingUrl ? String(d.recordingUrl) : null,
    recording_duration_seconds:
      typeof d.recordingDurationSeconds === 'number' && d.recordingDurationSeconds > 0
        ? d.recordingDurationSeconds
        : null,
    participant_recording_url: d.participantRecordingUrl ? String(d.participantRecordingUrl) : null,
    participant_recording_duration_seconds:
      typeof d.participantRecordingDurationSeconds === 'number' &&
      d.participantRecordingDurationSeconds > 0
        ? d.participantRecordingDurationSeconds
        : null,
    created_at: tsToIso(d.createdAt, d.startedAt),
  });

  const mapTranscript = (d: Record<string, unknown>): CallTranscriptSegment => ({
    id: String(d.id || ''),
    call_id: String(d.callId || ''),
    speaker_role: d.speakerRole === 'participant' ? 'participant' : 'caller',
    speaker_name: String(d.speakerName || ''),
    source_language: validLang(d.sourceLanguage, 'en'),
    target_language: validLang(d.targetLanguage, 'en'),
    detected_language: d.detectedLanguage ? validLang(d.detectedLanguage) : undefined,
    transcript_text: String(d.transcriptText || ''),
    translated_text: String(d.translatedText || ''),
    timestamp_seconds: typeof d.timestampSeconds === 'number' ? d.timestampSeconds : 0,
    latency_ms: typeof d.latencyMs === 'number' ? d.latencyMs : 0,
    created_at: tsToIso(d.createdAt),
  });

  const mapSummary = (d: Record<string, unknown>): CallSummary => ({
    id: String(d.id || ''),
    call_id: String(d.callId || ''),
    summary_text: String(d.summaryText || ''),
    structured_summary: sanitizeStructuredSummary(d.structuredSummary as StructuredSummary),
    approval_status: (d.approvalStatus as ApprovalStatus) || 'AI Draft',
    approved_by: d.approvedBy ? String(d.approvedBy) : null,
    approved_at: d.approvedAt ? String(d.approvedAt) : null,
    revision_history: Array.isArray(d.revisionHistory)
      ? (d.revisionHistory as ApprovalHistoryEntry[])
      : [],
    created_at: tsToIso(d.createdAt),
    updated_at: tsToIso(d.updatedAt),
  });

  const mapOrder = (d: Record<string, unknown>): BusinessRecord => ({
    id: String(d.id || ''),
    user_id: String(d.userId || ''),
    workspace_id: String(d.workspaceId || ''),
    call_id: String(d.callId || ''),
    project_id: d.projectId ? String(d.projectId) : null,
    record_type: (d.recordType as BusinessRecord['record_type']) || 'Order',
    title: String(d.title || ''),
    product_name: String(d.productName || ''),
    product_specifications: String(d.productSpecifications || ''),
    quantity: typeof d.quantity === 'number' ? d.quantity : null,
    unit: String(d.unit || ''),
    unit_price: typeof d.unitPrice === 'number' ? d.unitPrice : null,
    currency: String(d.currency || 'INR'),
    total_amount: typeof d.totalAmount === 'number' ? d.totalAmount : null,
    delivery_date: String(d.deliveryDate || ''),
    payment_terms: String(d.paymentTerms || ''),
    business_status: (d.businessStatus as BusinessStatus) || 'Discussed',
    approval_status: (d.approvalStatus as ApprovalStatus) || 'AI Draft',
    uncertainty_notes: String(d.uncertaintyNotes || ''),
    fulfillment_group_id: d.fulfillmentGroupId ? String(d.fulfillmentGroupId) : undefined,
    fulfillment_status: d.fulfillmentStatus
      ? (String(d.fulfillmentStatus) as FulfillmentStatus)
      : undefined,
    buyer_user_id: d.buyerUserId ? String(d.buyerUserId) : undefined,
    buyer_name: d.buyerName ? String(d.buyerName) : undefined,
    seller_user_id: d.sellerUserId ? String(d.sellerUserId) : undefined,
    seller_name: d.sellerName ? String(d.sellerName) : undefined,
    seller_delivered_at: d.sellerDeliveredAt ? String(d.sellerDeliveredAt) : null,
    buyer_confirmed_at: d.buyerConfirmedAt ? String(d.buyerConfirmedAt) : null,
    reference_number: d.referenceNumber ? String(d.referenceNumber) : undefined,
    bill_generated_at: d.billGeneratedAt ? String(d.billGeneratedAt) : null,
    seller_priced_at: d.sellerPricedAt ? String(d.sellerPricedAt) : null,
    created_at: tsToIso(d.createdAt),
    updated_at: tsToIso(d.updatedAt),
  });

  const unsubs: Unsubscribe[] = [];

  unsubs.push(
    onSnapshot(
      doc(db, 'users', uid),
      (snap) => {
        if (snap.exists()) {
          const d = snap.data();
          state.profile = {
            id: String(d.uid || uid),
            name: String(d.name || 'Merchant'),
            email: String(d.email || ''),
            phone: String(d.phone || ''),
            business_name: String(d.businessName || ''),
            preferred_language: validLang(d.preferredLanguage, 'en'),
            avatar_url: String(d.avatarUrl || ''),
            preferences: sanitizePreferences(d.preferences as UserPreferences),
            created_at: tsToIso(d.createdAt),
            activeWorkspaceId: String(d.activeWorkspaceId || ''),
            seeded: Boolean(d.seeded),
          };
          scheduleEmit();
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `users/${uid}`)
    )
  );

  const watchOwned = (colName: string, handler: (docs: Record<string, unknown>[]) => void) => {
    unsubs.push(
      onSnapshot(
        query(collection(db, colName), where('ownerUid', '==', uid)),
        (snap) => {
          handler(snap.docs.map((docSnap) => docSnap.data()));
          scheduleEmit();
        },
        (err) => handleFirestoreError(err, OperationType.LIST, colName)
      )
    );
  };

  const watchParticipant = (colName: string, handler: (docs: Record<string, unknown>[]) => void) => {
    unsubs.push(
      onSnapshot(
        query(collection(db, colName), where('participantUid', '==', uid)),
        (snap) => {
          handler(snap.docs.map((docSnap) => docSnap.data()));
          scheduleEmit();
        },
        (err) => handleFirestoreError(err, OperationType.LIST, colName)
      )
    );
  };

  watchOwned('workspaces', (rows) => {
    state.workspaces = rows
      .map((d) => ({
        id: String(d.id || ''),
        ownerUid: String(d.ownerUid || uid),
        name: String(d.name || ''),
        business_type: String(d.businessType || ''),
        gst_number: String(d.gstNumber || ''),
        address: String(d.address || ''),
        currency: String(d.currency || 'INR'),
        owner_id: String(d.personaId || d.ownerUid || uid),
        personaId: String(d.personaId || uid),
        personaName: String(d.personaName || ''),
        personaEmail: String(d.personaEmail || ''),
        personaPhone: String(d.personaPhone || ''),
        personaLanguage: validLang(d.personaLanguage, 'en'),
        personaAvatar: String(d.personaAvatar || ''),
        created_at: tsToIso(d.createdAt),
      }))
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  });

  watchOwned('teamMembers', (rows) => {
    state.teamMembers = rows.map((d) => ({
      id: String(d.id || ''),
      workspace_id: String(d.workspaceId || ''),
      name: String(d.name || ''),
      email: String(d.email || ''),
      phone: String(d.phone || ''),
      role: validRole(d.role, 'Operator'),
      preferred_language: validLang(d.preferredLanguage, 'en'),
      status: d.status === 'Invited' ? 'Invited' : 'Active',
      created_at: tsToIso(d.createdAt),
    }));
  });

  watchOwned('contacts', (rows) => {
    state.contacts = rows
      .map((d) => ({
        id: String(d.id || ''),
        user_id: String(d.userId || ''),
        workspace_id: String(d.workspaceId || ''),
        linked_user_id: d.linkedUserId ? String(d.linkedUserId) : null,
        name: String(d.name || ''),
        phone_number: String(d.phoneNumber || ''),
        business_name: String(d.businessName || ''),
        preferred_language: validLang(d.preferredLanguage, 'en'),
        notes: String(d.notes || ''),
        avatar_url: d.avatarUrl ? String(d.avatarUrl) : undefined,
        created_at: tsToIso(d.createdAt),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  });

  watchOwned('projects', (rows) => {
    state.projects = rows
      .map((d) => ({
        id: String(d.id || ''),
        user_id: String(d.userId || ''),
        workspace_id: String(d.workspaceId || ''),
        name: String(d.name || ''),
        description: String(d.description || ''),
        status: (d.status === 'On Hold' || d.status === 'Completed' ? d.status : 'Active') as Project['status'],
        notes: String(d.notes || ''),
        created_at: tsToIso(d.createdAt),
        updated_at: tsToIso(d.updatedAt),
      }))
      .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());
  });

  watchOwned('calls', (rows) => {
    ownedCalls = rows.map(mapCall);
  });
  watchParticipant('calls', (rows) => {
    partCalls = rows.map(mapCall);
  });

  watchOwned('callTranscripts', (rows) => {
    ownedTranscripts = rows.map(mapTranscript);
  });
  watchParticipant('callTranscripts', (rows) => {
    partTranscripts = rows.map(mapTranscript);
  });

  watchOwned('callSummaries', (rows) => {
    ownedSummaries = rows.map(mapSummary);
  });
  watchParticipant('callSummaries', (rows) => {
    partSummaries = rows
      .map(mapSummary)
      .filter((s) => s.approval_status === 'Approved');
  });

  watchOwned('orders', (rows) => {
    ownedOrders = rows.map(mapOrder);
  });
  watchParticipant('orders', (rows) => {
    partOrders = rows.map(mapOrder);
  });

  watchOwned('projectCallLinks', (rows) => {
    state.projectCallLinks = rows.map((d) => ({
      id: String(d.id || ''),
      project_id: String(d.projectId || ''),
      call_id: String(d.callId || ''),
      created_at: tsToIso(d.createdAt),
    }));
  });

  watchOwned('actionItems', (rows) => {
    state.actionItems = rows
      .map((d) => ({
        id: String(d.id || ''),
        call_id: String(d.callId || ''),
        project_id: d.projectId ? String(d.projectId) : null,
        workspace_id: String(d.workspaceId || ''),
        title: String(d.title || ''),
        description: String(d.description || ''),
        assigned_to: String(d.assignedTo || ''),
        due_date: String(d.dueDate || ''),
        status: (d.status === 'Done' ? 'Done' : 'Open') as ActionItem['status'],
        created_at: tsToIso(d.createdAt),
      }))
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  });

  watchOwned('notifications', (rows) => {
    state.notifications = rows
      .map((d) => ({
        id: String(d.id || ''),
        user_id: String(d.userId || ''),
        workspace_id: String(d.workspaceId || ''),
        type: (d.type as TradeNotification['type']) || 'order_to_deliver',
        title: String(d.title || ''),
        message: String(d.message || ''),
        fulfillment_group_id: String(d.fulfillmentGroupId || ''),
        project_id: d.projectId ? String(d.projectId) : null,
        call_id: d.callId ? String(d.callId) : null,
        read: Boolean(d.read),
        created_at: tsToIso(d.createdAt),
      }))
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  });

  watchOwned('templates', (rows) => {
    state.templates = rows.map((d) => ({
      id: String(d.id || ''),
      workspace_id: String(d.workspaceId || ''),
      name: String(d.name || ''),
      doc_type: (d.docType === 'Purchase Order' || d.docType === 'Quotation' ? d.docType : 'Invoice') as DocumentTemplate['doc_type'],
      company_header: String(d.companyHeader || ''),
      tax_id_gst: String(d.taxIdGst || ''),
      billing_address: String(d.billingAddress || ''),
      footer_notes: String(d.footerNotes || ''),
      terms_and_conditions: String(d.termsAndConditions || ''),
      accent_color: String(d.accentColor || '#0D9488'),
      show_tax_column: Boolean(d.showTaxColumn),
      tax_rate_percent: typeof d.taxRatePercent === 'number' ? d.taxRatePercent : 5,
      is_default: Boolean(d.isDefault),
      created_at: tsToIso(d.createdAt),
      updated_at: tsToIso(d.updatedAt),
    }));
  });

  watchOwned('auditLogs', (rows) => {
    state.auditLogs = rows
      .map((d) => ({
        id: String(d.id || ''),
        workspace_id: String(d.workspaceId || ''),
        timestamp: String(d.timestamp || tsToIso(d.createdAt)),
        actor_name: String(d.actorName || ''),
        actor_role: validRole(d.actorRole, 'Owner'),
        action: String(d.action || ''),
        resource_type: String(d.resourceType || ''),
        resource_id: String(d.resourceId || ''),
        details: String(d.details || ''),
      }))
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, 100);
  });

  return () => {
    for (const unsub of unsubs) unsub();
  };
}

export function buildWorkspaceBootstrap(
  snap: WorkspaceSnapshotData,
  selectedWorkspaceId: string,
  selectedMemberId: string,
  usageMetrics: UsageMetrics,
  rateLimit: RateLimitSnapshot
): WorkspaceBootstrap | null {
  if (snap.workspaces.length === 0) return null;

  const activeWs =
    snap.workspaces.find((w) => w.id === selectedWorkspaceId) ??
    snap.workspaces.find((w) => w.id === snap.profile.activeWorkspaceId) ??
    snap.workspaces[0];

  const wsId = activeWs.id;
  const activePersonaId = activeWs.personaId || snap.profile.id;

  const activeUser: UserProfile = {
    id: activePersonaId,
    name: activeWs.personaName || snap.profile.name,
    email: activeWs.personaEmail || snap.profile.email,
    phone: activeWs.personaPhone || snap.profile.phone,
    business_name: activeWs.name || snap.profile.business_name,
    preferred_language: activeWs.personaLanguage || snap.profile.preferred_language,
    avatar_url: activeWs.personaAvatar || snap.profile.avatar_url,
    preferences: snap.profile.preferences,
    created_at: activeWs.created_at || snap.profile.created_at,
  };

  const available_users: AvailableUserSummary[] = snap.workspaces.map((w) => ({
    id: w.id,
    name: w.personaName || snap.profile.name,
    email: w.personaEmail || snap.profile.email,
    business_name: w.name,
    preferred_language: w.personaLanguage || 'en',
    avatar_url: w.personaAvatar || snap.profile.avatar_url,
  }));

  const team_members = snap.teamMembers.filter((m) => m.workspace_id === wsId);
  const active_member: TeamMember =
    team_members.find((m) => m.id === selectedMemberId) ??
    team_members[0] ?? {
      id: makeClientId('mem'),
      workspace_id: wsId,
      name: activeUser.name,
      email: activeUser.email,
      phone: activeUser.phone || '',
      role: 'Owner',
      preferred_language: activeUser.preferred_language,
      status: 'Active',
      created_at: activeWs.created_at,
    };

  const contacts = snap.contacts.filter((c) => !c.workspace_id || c.workspace_id === wsId);
  const projects = snap.projects.filter((p) => !p.workspace_id || p.workspace_id === wsId);
  const projectIds = new Set(projects.map((p) => p.id));
  const attachedCallIds = new Set(
    snap.projectCallLinks.filter((l) => projectIds.has(l.project_id)).map((l) => l.call_id)
  );
  const calls = snap.calls.filter(
    (c) =>
      !c.workspace_id ||
      c.workspace_id === wsId ||
      c.participant_workspace_id === wsId ||
      c.participant_user_id === activeUser.id ||
      attachedCallIds.has(c.id)
  );
  const callIds = new Set(calls.map((c) => c.id));
  const callById = new Map(calls.map((c) => [c.id, c]));

  const summaries = snap.summaries.filter((s) => {
    if (!callIds.has(s.call_id)) return false;
    const call = callById.get(s.call_id);
    const isOwnerWs = !call?.workspace_id || call.workspace_id === wsId;
    return isOwnerWs || s.approval_status === 'Approved';
  });

  const records = snap.records.filter((r) =>
    r.workspace_id ? r.workspace_id === wsId : callIds.has(r.call_id)
  );
  const action_items = snap.actionItems.filter((a) => !a.workspace_id || a.workspace_id === wsId);
  const notifications = snap.notifications.filter(
    (n) => n.workspace_id === wsId || n.user_id === activeUser.id
  );
  const project_call_links = snap.projectCallLinks.filter(
    (l) => projectIds.has(l.project_id) || callIds.has(l.call_id)
  );
  const templates = snap.templates.filter((t) => t.workspace_id === wsId);
  const audit_logs = snap.auditLogs.filter((a) => a.workspace_id === wsId).slice(0, 100);

  return {
    user: activeUser,
    available_users,
    workspaces: snap.workspaces,
    active_workspace: activeWs,
    team_members,
    active_member,
    contacts,
    projects,
    calls,
    summaries,
    records,
    action_items,
    notifications,
    project_call_links,
    templates,
    audit_logs,
    usage_metrics: usageMetrics,
    rate_limit: rateLimit,
  };
}

export function buildCallDetailsFromSnap(
  snap: WorkspaceSnapshotData,
  callId: string
): CallDetailsResponse | null {
  const call = snap.calls.find((c) => c.id === callId);
  if (!call) return null;
  const contact = call.contact_id
    ? snap.contacts.find((ct) => ct.id === call.contact_id) ?? null
    : null;
  const project = call.project_id
    ? snap.projects.find((p) => p.id === call.project_id) ?? null
    : null;
  const transcripts = snap.transcripts.filter((t) => t.call_id === call.id);
  const summary = snap.summaries.find((s) => s.call_id === call.id) ?? null;
  const records = snap.records.filter((r) => r.call_id === call.id);
  const action_items = snap.actionItems.filter((a) => a.call_id === call.id);
  return {
    call,
    contact,
    project,
    transcripts,
    summary,
    records,
    action_items,
  };
}

function getCurrentUid(): string {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('You must be signed in to perform this action.');
  return uid;
}

async function localJson<T = unknown>(input: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(input, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : 'Request failed.'
    );
  }
  return data as T;
}

export async function fetchLocalWorkspaceSnapshot(): Promise<WorkspaceSnapshotData> {
  const seed = await localJson<{
    users: UserProfile[];
    workspaces: WorkspaceOrg[];
    team_members: TeamMember[];
    contacts: Contact[];
    projects: Project[];
    calls: CallSession[];
    call_transcripts: CallTranscriptSegment[];
    call_summaries: CallSummary[];
    business_records: BusinessRecord[];
    project_call_links: ProjectCallLink[];
    action_items: ActionItem[];
    notifications: TradeNotification[];
    templates: DocumentTemplate[];
    audit_logs: AuditLogEntry[];
  }>('/api/migration-seed');

  const users = seed.users ?? [];
  const primaryUser = users[0] ?? {
    id: 'user-local',
    name: 'Karthik Murugan',
    email: 'karthik@murugantraders.in',
    phone: '+91 98400 12345',
    business_name: 'Murugan Agro & Commodities',
    preferred_language: 'ta' as SupportedLanguage,
    avatar_url: '',
    preferences: sanitizePreferences(),
    created_at: new Date().toISOString(),
  };

  const workspaces: FirestoreWorkspaceDoc[] = (seed.workspaces ?? []).map((ws) => {
    const owner = users.find((u) => u.id === ws.owner_id) ?? primaryUser;
    return {
      ...ws,
      ownerUid: owner.id,
      personaId: owner.id,
      personaName: owner.name,
      personaEmail: owner.email,
      personaPhone: owner.phone || '',
      personaLanguage: owner.preferred_language || 'en',
      personaAvatar: owner.avatar_url || '',
    };
  });

  return {
    profile: {
      ...primaryUser,
      preferences: sanitizePreferences(primaryUser.preferences),
      activeWorkspaceId: workspaces[0]?.id || '',
      seeded: true,
    },
    workspaces,
    teamMembers: seed.team_members ?? [],
    contacts: seed.contacts ?? [],
    projects: seed.projects ?? [],
    calls: seed.calls ?? [],
    transcripts: seed.call_transcripts ?? [],
    summaries: seed.call_summaries ?? [],
    records: seed.business_records ?? [],
    projectCallLinks: seed.project_call_links ?? [],
    actionItems: seed.action_items ?? [],
    notifications: seed.notifications ?? [],
    templates: seed.templates ?? [],
    auditLogs: seed.audit_logs ?? [],
  };
}

export async function updateProfileFs(
  workspaceId: string,
  actor: TeamMember,
  currentPrefs: UserPreferences | undefined,
  patch: {
    name?: string;
    business_name?: string;
    email?: string;
    phone?: string;
    preferred_language?: SupportedLanguage;
    preferences?: Partial<UserPreferences>;
    activeWorkspaceId?: string;
  }
): Promise<void> {
  if (!auth.currentUser) {
    const { activeWorkspaceId: _ignored, ...rest } = patch;
    if (Object.keys(rest).length > 0) {
      await localJson('/api/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rest),
      });
    }
    return;
  }
  const uid = getCurrentUid();
  const mergedPrefs = sanitizePreferences({ ...currentPrefs, ...patch.preferences });

  const userUpdate: Record<string, unknown> = {
    preferences: mergedPrefs,
    updatedAt: serverTimestamp(),
  };
  if (typeof patch.name === 'string' && patch.name.trim()) {
    userUpdate.name = clampStr(patch.name, 120);
  }
  if (typeof patch.email === 'string' && patch.email.trim()) {
    userUpdate.email = clampStr(patch.email, 200);
  }
  if (typeof patch.phone === 'string') {
    userUpdate.phone = clampStr(patch.phone, 40);
  }
  if (typeof patch.business_name === 'string' && patch.business_name.trim()) {
    userUpdate.businessName = clampStr(patch.business_name, 160);
  }
  if (patch.preferred_language && VALID_LANGS.has(patch.preferred_language)) {
    userUpdate.preferredLanguage = patch.preferred_language;
  }
  if (typeof patch.activeWorkspaceId === 'string' && patch.activeWorkspaceId.trim()) {
    userUpdate.activeWorkspaceId = sanitizeId(patch.activeWorkspaceId);
  }

  try {
    await updateDoc(doc(db, 'users', uid), userUpdate);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users/${uid}`);
  }

  if (workspaceId) {
    const wsUpdate: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    let hasWsField = false;
    if (typeof patch.name === 'string' && patch.name.trim()) {
      wsUpdate.personaName = clampStr(patch.name, 120);
      hasWsField = true;
    }
    if (typeof patch.email === 'string' && patch.email.trim()) {
      wsUpdate.personaEmail = clampStr(patch.email, 200);
      hasWsField = true;
    }
    if (typeof patch.phone === 'string') {
      wsUpdate.personaPhone = clampStr(patch.phone, 40);
      hasWsField = true;
    }
    if (typeof patch.business_name === 'string' && patch.business_name.trim()) {
      wsUpdate.name = clampStr(patch.business_name, 160);
      hasWsField = true;
    }
    if (patch.preferred_language && VALID_LANGS.has(patch.preferred_language)) {
      wsUpdate.personaLanguage = patch.preferred_language;
      hasWsField = true;
    }
    if (hasWsField) {
      try {
        await updateDoc(doc(db, 'workspaces', workspaceId), wsUpdate);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `workspaces/${workspaceId}`);
      }
    }

    const audit = buildAuditDoc({
      ownerUid: uid,
      workspaceId,
      actorName: actor.name,
      actorRole: actor.role,
      action: 'profile.updated',
      resourceType: 'UserProfile',
      resourceId: uid,
      details: `Updated profile or preferences.`,
    });
    await commitInChunks([audit], 5, 'auditLogs');
  }
}

export async function createWorkspaceFs(
  user: UserProfile,
  actor: TeamMember,
  input: { name: string; business_type?: string; gst_number?: string; address?: string }
): Promise<string> {
  if (!auth.currentUser) {
    const created = await localJson<{ id: string }>('/api/workspaces', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    return created.id;
  }
  const uid = getCurrentUid();
  const wsId = makeClientId('ws');
  const personaId = makeClientId('usr');
  try {
    await setDoc(doc(db, 'workspaces', wsId), {
      id: wsId,
      ownerUid: uid,
      name: clampStr(input.name, 160) || 'New Workspace',
      businessType: clampStr(input.business_type || 'Wholesale Trade', 120),
      gstNumber: clampStr(input.gst_number || '', 40),
      address: clampStr(input.address || '', 300),
      currency: 'INR',
      personaId,
      personaName: clampStr(user.name, 120) || 'Owner',
      personaEmail: clampStr(user.email || auth.currentUser?.email || '', 200),
      personaPhone: clampStr(user.phone || '', 40),
      personaLanguage: validLang(user.preferred_language, 'en'),
      personaAvatar: clampStr(user.avatar_url || '', 500),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `workspaces/${wsId}`);
  }

  const memId = makeClientId('mem');
  const tplId = makeClientId('tpl');
  await commitInChunks(
    [
      {
        ref: doc(db, 'teamMembers', memId),
        data: {
          id: memId,
          ownerUid: uid,
          workspaceId: wsId,
          name: clampStr(user.name, 120) || 'Owner',
          email: clampStr(user.email || 'owner@vyaparvoice.in', 200) || 'owner@vyaparvoice.in',
          phone: clampStr(user.phone || '', 40),
          role: 'Owner',
          preferredLanguage: validLang(user.preferred_language, 'en'),
          status: 'Active',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      },
      {
        ref: doc(db, 'templates', tplId),
        data: {
          id: tplId,
          ownerUid: uid,
          workspaceId: wsId,
          name: 'Standard GST Tax Invoice',
          docType: 'Invoice',
          companyHeader: clampStr(input.name, 160),
          taxIdGst: clampStr(input.gst_number || '', 40),
          billingAddress: clampStr(input.address || '', 300),
          footerNotes: 'Thank you for your business.',
          termsAndConditions: 'Payment due as agreed.',
          accentColor: '#0D9488',
          showTaxColumn: true,
          taxRatePercent: 5,
          isDefault: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      },
      buildAuditDoc({
        ownerUid: uid,
        workspaceId: wsId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'workspace.created',
        resourceType: 'Workspace',
        resourceId: wsId,
        details: `Created workspace "${clampStr(input.name, 160)}".`,
      }),
    ],
    5,
    'workspaces-children'
  );
  return wsId;
}

export async function addTeamMemberFs(
  workspaceId: string,
  actor: TeamMember,
  input: { name: string; email: string; phone?: string; role: UserRole; preferred_language: SupportedLanguage }
): Promise<void> {
  if (!auth.currentUser) {
    await localJson('/api/team', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    return;
  }
  const uid = getCurrentUid();
  const id = makeClientId('mem');
  await commitInChunks(
    [
      {
        ref: doc(db, 'teamMembers', id),
        data: {
          id,
          ownerUid: uid,
          workspaceId,
          name: clampStr(input.name, 120) || 'Member',
          email: clampStr(input.email, 200) || 'team@vyaparvoice.in',
          phone: clampStr(input.phone || '', 40),
          role: validRole(input.role, 'Operator'),
          preferredLanguage: validLang(input.preferred_language, 'en'),
          status: 'Active',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      },
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'team.member_added',
        resourceType: 'TeamMember',
        resourceId: id,
        details: `Added ${clampStr(input.name, 120)} (${input.role}).`,
      }),
    ],
    5,
    'teamMembers'
  );
}

export async function updateTeamMemberFs(
  workspaceId: string,
  actor: TeamMember,
  memberId: string,
  patch: { role?: UserRole; status?: 'Active' | 'Invited' }
): Promise<void> {
  if (!auth.currentUser) {
    await localJson(`/api/team/${encodeURIComponent(memberId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    return;
  }
  const uid = getCurrentUid();
  try {
    await updateDoc(doc(db, 'teamMembers', memberId), {
      ...(patch.role ? { role: validRole(patch.role) } : {}),
      ...(patch.status ? { status: patch.status } : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `teamMembers/${memberId}`);
  }
  await commitInChunks(
    [
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'team.role_updated',
        resourceType: 'TeamMember',
        resourceId: memberId,
        details: `Updated team member ${memberId}${patch.role ? ` role to ${patch.role}` : ''}.`,
      }),
    ],
    5,
    'auditLogs'
  );
}

export async function deleteTeamMemberFs(
  workspaceId: string,
  actor: TeamMember,
  memberId: string
): Promise<void> {
  if (!auth.currentUser) {
    await localJson(`/api/team/${encodeURIComponent(memberId)}`, { method: 'DELETE' });
    return;
  }
  const uid = getCurrentUid();
  try {
    await deleteDoc(doc(db, 'teamMembers', memberId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `teamMembers/${memberId}`);
  }
  await commitInChunks(
    [
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'team.member_removed',
        resourceType: 'TeamMember',
        resourceId: memberId,
        details: `Removed team member ${memberId}.`,
      }),
    ],
    5,
    'auditLogs'
  );
}

export async function createTemplateFs(
  workspace: WorkspaceOrg,
  actor: TeamMember,
  existingTemplates: DocumentTemplate[],
  input: {
    name: string;
    doc_type: DocumentTemplate['doc_type'];
    company_header?: string;
    tax_id_gst?: string;
    billing_address?: string;
    footer_notes?: string;
    terms_and_conditions?: string;
    show_tax_column: boolean;
    tax_rate_percent: number;
    is_default: boolean;
  }
): Promise<void> {
  if (!auth.currentUser) {
    await localJson('/api/templates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    return;
  }
  const uid = getCurrentUid();
  if (input.is_default) {
    for (const t of existingTemplates) {
      if (t.workspace_id === workspace.id && t.is_default) {
        try {
          await updateDoc(doc(db, 'templates', t.id), {
            isDefault: false,
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, `templates/${t.id}`);
        }
      }
    }
  }
  const id = makeClientId('tpl');
  await commitInChunks(
    [
      {
        ref: doc(db, 'templates', id),
        data: {
          id,
          ownerUid: uid,
          workspaceId: workspace.id,
          name: clampStr(input.name, 160) || 'Template',
          docType:
            input.doc_type === 'Purchase Order' || input.doc_type === 'Quotation'
              ? input.doc_type
              : 'Invoice',
          companyHeader: clampStr(input.company_header || workspace.name, 160),
          taxIdGst: clampStr(input.tax_id_gst ?? workspace.gst_number, 40),
          billingAddress: clampStr(input.billing_address ?? workspace.address, 300),
          footerNotes: clampStr(input.footer_notes || '', 500),
          termsAndConditions: clampStr(input.terms_and_conditions || '', 500),
          accentColor: '#0D9488',
          showTaxColumn: Boolean(input.show_tax_column),
          taxRatePercent: Math.max(0, Math.min(40, Number(input.tax_rate_percent) || 0)),
          isDefault: Boolean(input.is_default),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      },
      buildAuditDoc({
        ownerUid: uid,
        workspaceId: workspace.id,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'template.created',
        resourceType: 'DocumentTemplate',
        resourceId: id,
        details: `Created ${input.doc_type} template "${clampStr(input.name, 160)}".`,
      }),
    ],
    5,
    'templates'
  );
}

export async function setDefaultTemplateFs(
  workspaceId: string,
  actor: TeamMember,
  existingTemplates: DocumentTemplate[],
  templateId: string
): Promise<void> {
  if (!auth.currentUser) {
    await localJson(`/api/templates/${encodeURIComponent(templateId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_default: true }),
    });
    return;
  }
  const uid = getCurrentUid();
  for (const t of existingTemplates) {
    if (t.workspace_id === workspaceId && (t.is_default || t.id === templateId)) {
      try {
        await updateDoc(doc(db, 'templates', t.id), {
          isDefault: t.id === templateId,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `templates/${t.id}`);
      }
    }
  }
  await commitInChunks(
    [
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'template.updated',
        resourceType: 'DocumentTemplate',
        resourceId: templateId,
        details: `Set template ${templateId} as default.`,
      }),
    ],
    5,
    'auditLogs'
  );
}

export async function deleteTemplateFs(
  workspaceId: string,
  actor: TeamMember,
  templateId: string
): Promise<void> {
  if (!auth.currentUser) {
    await localJson(`/api/templates/${encodeURIComponent(templateId)}`, { method: 'DELETE' });
    return;
  }
  const uid = getCurrentUid();
  try {
    await deleteDoc(doc(db, 'templates', templateId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `templates/${templateId}`);
  }
  await commitInChunks(
    [
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'template.deleted',
        resourceType: 'DocumentTemplate',
        resourceId: templateId,
        details: `Deleted template ${templateId}.`,
      }),
    ],
    5,
    'auditLogs'
  );
}

export async function createContactFs(
  workspaceId: string,
  user: UserProfile,
  actor: TeamMember,
  allWorkspaces: FirestoreWorkspaceDoc[],
  input: {
    name: string;
    phone_number: string;
    business_name?: string;
    preferred_language: SupportedLanguage;
    notes?: string;
  }
): Promise<void> {
  if (!auth.currentUser) {
    await localJson('/api/contacts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    return;
  }
  const uid = getCurrentUid();
  const id = makeClientId('contact');
  const normName = input.name.trim().toLowerCase();
  const normPhone = input.phone_number.replace(/\s+/g, '');
  const matchedWs = allWorkspaces.find(
    (w) =>
      w.personaId !== user.id &&
      (w.personaName.toLowerCase() === normName ||
        (normPhone && w.personaPhone.replace(/\s+/g, '') === normPhone))
  );

  await commitInChunks(
    [
      {
        ref: doc(db, 'contacts', id),
        data: {
          id,
          ownerUid: uid,
          workspaceId,
          userId: sanitizeId(user.id),
          linkedUserId: matchedWs?.personaId ? sanitizeId(matchedWs.personaId) : '',
          name: clampStr(input.name, 120) || 'Contact',
          phoneNumber: clampStr(input.phone_number, 40) || '+91 00000 00000',
          businessName: clampStr(input.business_name || '', 160),
          preferredLanguage: validLang(input.preferred_language, 'en'),
          notes: clampStr(input.notes || '', 1000),
          avatarUrl: '',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      },
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'contact.created',
        resourceType: 'Contact',
        resourceId: id,
        details: `Added contact ${clampStr(input.name, 120)} (${clampStr(input.phone_number, 40)}).`,
      }),
    ],
    5,
    'contacts'
  );
}

export async function updateContactFs(
  workspaceId: string,
  actor: TeamMember,
  contactId: string,
  input: {
    name?: string;
    phone_number?: string;
    business_name?: string;
    preferred_language?: SupportedLanguage;
    notes?: string;
  }
): Promise<void> {
  if (!auth.currentUser) {
    await localJson(`/api/contacts/${encodeURIComponent(contactId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    return;
  }
  const uid = getCurrentUid();
  try {
    await updateDoc(doc(db, 'contacts', contactId), {
      ...(input.name !== undefined ? { name: clampStr(input.name, 120) || 'Contact' } : {}),
      ...(input.phone_number !== undefined
        ? { phoneNumber: clampStr(input.phone_number, 40) || '+91 00000 00000' }
        : {}),
      ...(input.business_name !== undefined
        ? { businessName: clampStr(input.business_name, 160) }
        : {}),
      ...(input.preferred_language !== undefined
        ? { preferredLanguage: validLang(input.preferred_language, 'en') }
        : {}),
      ...(input.notes !== undefined ? { notes: clampStr(input.notes, 1000) } : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `contacts/${contactId}`);
  }
  await commitInChunks(
    [
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'contact.updated',
        resourceType: 'Contact',
        resourceId: contactId,
        details: `Updated contact ${clampStr(input.name || contactId, 120)}.`,
      }),
    ],
    5,
    'auditLogs'
  );
}

export async function deleteContactFs(
  workspaceId: string,
  actor: TeamMember,
  contactId: string,
  contactName: string
): Promise<void> {
  if (!auth.currentUser) {
    await localJson(`/api/contacts/${encodeURIComponent(contactId)}`, { method: 'DELETE' });
    return;
  }
  const uid = getCurrentUid();
  try {
    await deleteDoc(doc(db, 'contacts', contactId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `contacts/${contactId}`);
  }
  await commitInChunks(
    [
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'contact.deleted',
        resourceType: 'Contact',
        resourceId: contactId,
        details: `Deleted contact ${contactName}.`,
      }),
    ],
    5,
    'auditLogs'
  );
}

export async function createProjectFs(
  workspaceId: string,
  user: UserProfile,
  actor: TeamMember,
  input: { name: string; description?: string; notes?: string }
): Promise<Project> {
  if (!auth.currentUser) {
    return await localJson<Project>('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
  }
  const uid = getCurrentUid();
  const id = makeClientId('proj');
  const now = new Date().toISOString();
  await commitInChunks(
    [
      {
        ref: doc(db, 'projects', id),
        data: {
          id,
          ownerUid: uid,
          workspaceId,
          userId: sanitizeId(user.id),
          name: clampStr(input.name, 160) || 'New Project',
          description: clampStr(input.description || '', 1000),
          status: 'Active',
          notes: clampKeepSpace(input.notes || '', 2000),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      },
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'project.created',
        resourceType: 'Project',
        resourceId: id,
        details: `Created project "${clampStr(input.name, 160)}".`,
      }),
    ],
    5,
    'projects'
  );
  return {
    id,
    user_id: user.id,
    workspace_id: workspaceId,
    name: clampStr(input.name, 160),
    description: clampStr(input.description || '', 1000),
    status: 'Active',
    notes: clampKeepSpace(input.notes || '', 2000),
    created_at: now,
    updated_at: now,
  };
}

export async function updateProjectFs(
  workspaceId: string,
  actor: TeamMember,
  projectId: string,
  patch: { name?: string; description?: string; status?: Project['status']; notes?: string }
): Promise<void> {
  if (!auth.currentUser) {
    await localJson(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    return;
  }
  const uid = getCurrentUid();
  try {
    await updateDoc(doc(db, 'projects', projectId), {
      ...(patch.name !== undefined ? { name: clampStr(patch.name, 160) || 'Project' } : {}),
      ...(patch.description !== undefined
        ? { description: clampStr(patch.description, 1000) }
        : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.notes !== undefined ? { notes: clampKeepSpace(patch.notes, 2000) } : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `projects/${projectId}`);
  }
  await commitInChunks(
    [
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'project.updated',
        resourceType: 'Project',
        resourceId: projectId,
        details: `Updated project ${projectId}.`,
      }),
    ],
    5,
    'auditLogs'
  );
}

export async function linkCallToProjectFs(
  workspaceId: string,
  actor: TeamMember,
  projectId: string,
  callId: string,
  existingRecords: BusinessRecord[],
  existingActions: ActionItem[]
): Promise<void> {
  if (!auth.currentUser) {
    await localJson(`/api/projects/${encodeURIComponent(projectId)}/calls`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ call_id: callId }),
    });
    return;
  }
  const uid = getCurrentUid();
  const linkId = makeClientId('link');
  await commitInChunks(
    [
      {
        ref: doc(db, 'projectCallLinks', linkId),
        data: {
          id: linkId,
          ownerUid: uid,
          workspaceId,
          projectId,
          callId,
          createdAt: serverTimestamp(),
        },
      },
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'project.call_linked',
        resourceType: 'Project',
        resourceId: projectId,
        details: `Attached call ${callId} as proof to project ${projectId}.`,
      }),
    ],
    5,
    'projectCallLinks'
  );

  for (const r of existingRecords) {
    if (r.call_id === callId && (!r.workspace_id || r.workspace_id === workspaceId) && !r.project_id) {
      try {
        await updateDoc(doc(db, 'orders', r.id), { projectId, updatedAt: serverTimestamp() });
      } catch {
        // Ignore if record is locked/completed
      }
    }
  }
  for (const a of existingActions) {
    if (a.call_id === callId && (!a.workspace_id || a.workspace_id === workspaceId) && !a.project_id) {
      try {
        await updateDoc(doc(db, 'actionItems', a.id), { projectId, updatedAt: serverTimestamp() });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `actionItems/${a.id}`);
      }
    }
  }
}

export async function createCallFs(
  workspaceId: string,
  user: UserProfile,
  actor: TeamMember,
  contacts: Contact[],
  allWorkspaces: FirestoreWorkspaceDoc[],
  payload: {
    contact_id?: string | null;
    contact_name: string;
    contact_phone: string;
    contact_business: string;
    source_language: SupportedLanguage;
    target_language: SupportedLanguage;
    auto_detect_language?: boolean;
    consent_transcription: boolean;
    project_id: string | null;
    topic?: string;
    scheduled_at?: string | null;
    reminder_minutes?: number;
  }
): Promise<CallSession> {
  if (!auth.currentUser) {
    return await localJson<CallSession>('/api/calls', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }
  const uid = getCurrentUid();
  const id = makeClientId('call');
  const roomCode = makeRoomCode();
  const now = new Date().toISOString();
  const isScheduled = Boolean(payload.scheduled_at && payload.scheduled_at.trim());
  const startedAt = isScheduled ? payload.scheduled_at!.trim() : now;

  const matchedContact = payload.contact_id
    ? contacts.find((c) => c.id === payload.contact_id)
    : undefined;
  const normName = (matchedContact?.name || payload.contact_name).trim().toLowerCase();
  const normPhone = (matchedContact?.phone_number || payload.contact_phone).replace(/\s+/g, '');
  const participantWs = allWorkspaces.find(
    (w) =>
      w.personaId !== user.id &&
      ((matchedContact?.linked_user_id && w.personaId === matchedContact.linked_user_id) ||
        w.personaName.toLowerCase() === normName ||
        (normPhone && w.personaPhone.replace(/\s+/g, '') === normPhone))
  );

  const callData = {
    id,
    ownerUid: uid,
    participantUid: '',
    workspaceId,
    participantWorkspaceId: participantWs?.id || '',
    callerId: sanitizeId(user.id),
    callerName: clampStr(user.name, 120),
    participantUserId: participantWs?.personaId ? sanitizeId(participantWs.personaId) : '',
    contactId: matchedContact?.id || '',
    contactName: clampStr(matchedContact?.name || payload.contact_name || 'Partner', 120) || 'Partner',
    contactPhone: clampStr(matchedContact?.phone_number || payload.contact_phone || '', 40),
    contactBusiness: clampStr(matchedContact?.business_name || payload.contact_business || '', 160),
    roomCode,
    startedAt: clampStr(startedAt, 64),
    endedAt: '',
    scheduledAt: isScheduled ? clampStr(payload.scheduled_at || '', 64) : '',
    reminderMinutes:
      typeof payload.reminder_minutes === 'number'
        ? Math.max(0, Math.min(10080, Math.round(payload.reminder_minutes)))
        : 15,
    durationSeconds: 0,
    callStatus: isScheduled ? 'scheduled' : 'active',
    sourceLanguage: validLang(payload.source_language, 'en'),
    targetLanguage: validLang(payload.target_language, 'en'),
    autoDetectLanguage: Boolean(payload.auto_detect_language),
    consentTranscription: Boolean(payload.consent_transcription),
    projectId: payload.project_id ? sanitizeId(payload.project_id) : '',
    topic: clampStr(payload.topic || '', 300),
    recordingUrl: '',
    recordingDurationSeconds: 0,
    participantRecordingUrl: '',
    participantRecordingDurationSeconds: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'calls', id), callData);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `calls/${id}`);
  }

  const followOps: BatchWriteOp[] = [
    {
      ref: doc(db, 'roomInvites', roomCode),
      data: {
        roomCode,
        callId: id,
        ownerUid: uid,
        callerName: clampStr(user.name, 120) || 'Caller',
        sourceLanguage: validLang(payload.source_language, 'en'),
        targetLanguage: validLang(payload.target_language, 'en'),
        createdAt: serverTimestamp(),
      },
    },
    buildAuditDoc({
      ownerUid: uid,
      workspaceId,
      actorName: actor.name,
      actorRole: actor.role,
      action: isScheduled ? 'call.scheduled' : 'call.started',
      resourceType: 'CallSession',
      resourceId: id,
      details: `${isScheduled ? 'Scheduled' : 'Started'} call with ${callData.contactName} (Room ${roomCode}).`,
    }),
  ];

  if (payload.project_id) {
    const linkId = makeClientId('link');
    followOps.push({
      ref: doc(db, 'projectCallLinks', linkId),
      data: {
        id: linkId,
        ownerUid: uid,
        workspaceId,
        projectId: payload.project_id,
        callId: id,
        createdAt: serverTimestamp(),
      },
    });
  }

  await commitInChunks(followOps, 5, 'calls-follow');

  return {
    id,
    caller_id: user.id,
    caller_name: user.name,
    workspace_id: workspaceId,
    participant_user_id: participantWs?.personaId || null,
    participant_workspace_id: participantWs?.id || null,
    contact_id: matchedContact?.id || null,
    contact_name: callData.contactName,
    contact_phone: callData.contactPhone,
    contact_business: callData.contactBusiness,
    room_code: roomCode,
    started_at: startedAt,
    ended_at: null,
    scheduled_at: isScheduled ? startedAt : null,
    reminder_minutes: callData.reminderMinutes,
    duration_seconds: 0,
    call_status: isScheduled ? 'scheduled' : 'active',
    source_language: callData.sourceLanguage,
    target_language: callData.targetLanguage,
    auto_detect_language: callData.autoDetectLanguage,
    consent_transcription: callData.consentTranscription,
    project_id: payload.project_id,
    topic: callData.topic,
    recording_url: null,
    recording_duration_seconds: null,
    participant_recording_url: null,
    participant_recording_duration_seconds: null,
    created_at: now,
  };
}

export async function startScheduledCallFs(
  workspaceId: string,
  actor: TeamMember,
  call: CallSession
): Promise<CallSession> {
  if (!auth.currentUser) {
    return await localJson<CallSession>(
      `/api/calls/${encodeURIComponent(call.id)}/start-scheduled`,
      { method: 'POST' }
    );
  }
  const uid = getCurrentUid();
  const now = new Date().toISOString();
  try {
    await updateDoc(doc(db, 'calls', call.id), {
      callStatus: 'active',
      startedAt: now,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `calls/${call.id}`);
  }
  await commitInChunks(
    [
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'call.scheduled_started',
        resourceType: 'CallSession',
        resourceId: call.id,
        details: `Started scheduled call with ${call.contact_name}.`,
      }),
    ],
    5,
    'auditLogs'
  );
  return { ...call, call_status: 'active', started_at: now };
}

export async function joinRoomByCodeFs(
  workspaceId: string,
  user: UserProfile,
  roomCodeInput: string,
  localCalls: CallSession[],
  localTranscripts: CallTranscriptSegment[]
): Promise<{ call: CallSession; transcripts: CallTranscriptSegment[]; role: 'caller' | 'participant' }> {
  if (!auth.currentUser) {
    const code = roomCodeInput.trim().toUpperCase();
    const res = await localJson<{ call: CallSession; transcripts?: CallTranscriptSegment[] }>(
      `/api/calls/by-room/${encodeURIComponent(code)}`
    );
    const isOwnerWs = !res.call.workspace_id || res.call.workspace_id === workspaceId;
    return {
      call: res.call,
      transcripts: res.transcripts ?? [],
      role: isOwnerWs ? 'caller' : 'participant',
    };
  }
  const uid = getCurrentUid();
  const roomCode = roomCodeInput.trim().toUpperCase();

  // Check local synced calls first (same-account multi-tab or workspace switch)
  const localMatch = localCalls.find((c) => c.room_code.toUpperCase() === roomCode);
  if (localMatch) {
    const isOwnerWs = !localMatch.workspace_id || localMatch.workspace_id === workspaceId;
    return {
      call: localMatch,
      transcripts: localTranscripts.filter((t) => t.call_id === localMatch.id),
      role: isOwnerWs ? 'caller' : 'participant',
    };
  }

  let inviteSnap;
  try {
    inviteSnap = await getDoc(doc(db, 'roomInvites', roomCode));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `roomInvites/${roomCode}`);
  }

  if (!inviteSnap.exists()) {
    throw new Error(`Call room ${roomCode} was not found.`);
  }

  const invite = inviteSnap.data() as {
    roomCode: string;
    callId: string;
    ownerUid: string;
  };

  try {
    await updateDoc(doc(db, 'calls', invite.callId), {
      participantUid: uid,
      participantUserId: sanitizeId(user.id),
      participantWorkspaceId: sanitizeId(workspaceId),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `calls/${invite.callId}`);
  }

  let callSnap;
  try {
    callSnap = await getDoc(doc(db, 'calls', invite.callId));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `calls/${invite.callId}`);
  }

  if (!callSnap.exists()) {
    throw new Error(`Call session for room ${roomCode} was not found.`);
  }

  const d = callSnap.data();
  const joinedCall: CallSession = {
    id: String(d.id || invite.callId),
    caller_id: String(d.callerId || ''),
    caller_name: String(d.callerName || ''),
    workspace_id: String(d.workspaceId || ''),
    participant_user_id: d.participantUserId ? String(d.participantUserId) : null,
    participant_workspace_id: d.participantWorkspaceId ? String(d.participantWorkspaceId) : null,
    contact_id: d.contactId ? String(d.contactId) : null,
    contact_name: String(d.contactName || ''),
    contact_phone: String(d.contactPhone || ''),
    contact_business: String(d.contactBusiness || ''),
    room_code: String(d.roomCode || roomCode),
    started_at: String(d.startedAt || new Date().toISOString()),
    ended_at: d.endedAt ? String(d.endedAt) : null,
    scheduled_at: d.scheduledAt ? String(d.scheduledAt) : null,
    reminder_minutes: typeof d.reminderMinutes === 'number' ? d.reminderMinutes : 15,
    duration_seconds: typeof d.durationSeconds === 'number' ? d.durationSeconds : 0,
    call_status: (d.callStatus as CallStatus) || 'active',
    source_language: validLang(d.sourceLanguage, 'en'),
    target_language: validLang(d.targetLanguage, 'en'),
    auto_detect_language: Boolean(d.autoDetectLanguage),
    consent_transcription: Boolean(d.consentTranscription),
    project_id: d.projectId ? String(d.projectId) : null,
    topic: d.topic ? String(d.topic) : '',
    recording_url: d.recordingUrl ? String(d.recordingUrl) : null,
    recording_duration_seconds:
      typeof d.recordingDurationSeconds === 'number' && d.recordingDurationSeconds > 0
        ? d.recordingDurationSeconds
        : null,
    participant_recording_url: d.participantRecordingUrl ? String(d.participantRecordingUrl) : null,
    participant_recording_duration_seconds:
      typeof d.participantRecordingDurationSeconds === 'number' &&
      d.participantRecordingDurationSeconds > 0
        ? d.participantRecordingDurationSeconds
        : null,
    created_at: tsToIso(d.createdAt, d.startedAt),
  };

  return {
    call: joinedCall,
    transcripts: localTranscripts.filter((t) => t.call_id === joinedCall.id),
    role: invite.ownerUid === uid ? 'caller' : 'participant',
  };
}

export async function saveCallTranscriptSegmentFs(
  call: CallSession,
  segment: CallTranscriptSegment,
  ownerUidOverride?: string
): Promise<void> {
  if (!auth.currentUser) return;
  const uid = getCurrentUid();
  let callOwnerUid = ownerUidOverride || uid;
  let callParticipantUid = '';
  try {
    const cSnap = await getDoc(doc(db, 'calls', call.id));
    if (cSnap.exists()) {
      const cData = cSnap.data();
      callOwnerUid = String(cData.ownerUid || callOwnerUid);
      callParticipantUid = String(cData.participantUid || '');
    }
  } catch {
    // fallback to caller uid
  }
  if (!callParticipantUid && callOwnerUid !== uid) {
    callParticipantUid = uid;
  }

  const segId = sanitizeId(segment.id || makeClientId('tr'));
  try {
    await setDoc(doc(db, 'callTranscripts', segId), {
      id: segId,
      ownerUid: callOwnerUid,
      participantUid: callParticipantUid,
      callId: call.id,
      speakerRole: segment.speaker_role === 'participant' ? 'participant' : 'caller',
      speakerName: clampStr(segment.speaker_name || 'Speaker', 120) || 'Speaker',
      sourceLanguage: validLang(segment.source_language, 'en'),
      targetLanguage: validLang(segment.target_language, 'en'),
      detectedLanguage: segment.detected_language ? validLang(segment.detected_language) : '',
      transcriptText: clampKeepSpace(segment.transcript_text || '', 5000),
      translatedText: clampKeepSpace(segment.translated_text || '', 5000),
      timestampSeconds: Math.max(0, Math.min(86400, Math.round(segment.timestamp_seconds || 0))),
      latencyMs: Math.max(0, Math.min(120000, Math.round(segment.latency_ms || 0))),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `callTranscripts/${segId}`);
  }
}

export async function saveCallRecordingMetaFs(
  workspaceId: string,
  user: UserProfile,
  actor: TeamMember,
  callId: string,
  party: 'caller' | 'participant',
  recordingUrl: string,
  durationSeconds: number
): Promise<void> {
  if (!auth.currentUser) return;
  const uid = getCurrentUid();
  const patch: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  let isOwner = true;
  try {
    const snap = await getDoc(doc(db, 'calls', callId));
    if (snap.exists()) {
      isOwner = snap.data().ownerUid === uid;
    }
  } catch {
    // ignore
  }

  if (party === 'participant') {
    patch.participantRecordingUrl = clampStr(recordingUrl, 300);
    patch.participantRecordingDurationSeconds = Math.max(0, Math.min(86400, Math.round(durationSeconds)));
    if (!isOwner) {
      patch.participantUid = uid;
      patch.participantUserId = sanitizeId(user.id);
      patch.participantWorkspaceId = sanitizeId(workspaceId);
    }
  } else {
    patch.recordingUrl = clampStr(recordingUrl, 300);
    patch.recordingDurationSeconds = Math.max(0, Math.min(86400, Math.round(durationSeconds)));
  }

  try {
    await updateDoc(doc(db, 'calls', callId), patch);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `calls/${callId}`);
  }

  if (isOwner) {
    await commitInChunks(
      [
        buildAuditDoc({
          ownerUid: uid,
          workspaceId,
          actorName: actor.name,
          actorRole: actor.role,
          action: 'call.recording_saved',
          resourceType: 'CallSession',
          resourceId: callId,
          details: `Saved ${party} audio recording proof (${Math.round(durationSeconds)}s).`,
        }),
      ],
      5,
      'auditLogs'
    );
  }
}

export async function endCallFs(
  workspaceId: string,
  actor: TeamMember,
  call: CallSession,
  durationSeconds: number
): Promise<void> {
  if (!auth.currentUser) {
    await localJson(`/api/calls/${encodeURIComponent(call.id)}/end`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ duration_seconds: durationSeconds }),
    });
    return;
  }
  const uid = getCurrentUid();
  let isOwner = true;
  try {
    const snap = await getDoc(doc(db, 'calls', call.id));
    if (snap.exists()) {
      isOwner = snap.data().ownerUid === uid;
    }
  } catch {
    // ignore
  }
  const clampedDuration = Math.max(1, Math.min(86400, Math.round(durationSeconds)));
  const updateData: Record<string, unknown> = {
    callStatus: 'completed',
    endedAt: clampStr(new Date().toISOString(), 64),
    durationSeconds: clampedDuration,
    updatedAt: serverTimestamp(),
  };
  if (!isOwner) {
    updateData.participantUid = uid;
  }

  try {
    await updateDoc(doc(db, 'calls', call.id), updateData);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `calls/${call.id}`);
  }

  if (isOwner) {
    await commitInChunks(
      [
        buildAuditDoc({
          ownerUid: uid,
          workspaceId,
          actorName: actor.name,
          actorRole: actor.role,
          action: 'call.ended',
          resourceType: 'CallSession',
          resourceId: call.id,
          details: `Ended call with ${call.contact_name} (${clampedDuration}s).`,
        }),
      ],
      5,
      'auditLogs'
    );
  }
}

export async function saveCallSummaryExtractionFs(
  workspaceId: string,
  user: UserProfile,
  actor: TeamMember,
  call: CallSession,
  existingSummary: CallSummary | null,
  existingDraftRecords: BusinessRecord[],
  existingActions: ActionItem[],
  extraction: {
    summary: CallSummary;
    records: BusinessRecord[];
    action_items: ActionItem[];
  }
): Promise<void> {
  if (!auth.currentUser) return;
  const uid = getCurrentUid();
  const sumId = existingSummary?.id || sanitizeId(extraction.summary.id || makeClientId('sum'));
  const now = new Date().toISOString();

  let callParticipantUid = '';
  try {
    const cSnap = await getDoc(doc(db, 'calls', call.id));
    if (cSnap.exists()) {
      callParticipantUid = String(cSnap.data().participantUid || '');
    }
  } catch {
    // ignore
  }

  const revHistory = [
    ...(existingSummary?.revision_history ?? []),
    {
      timestamp: now,
      actor: 'VyaparVoice AI',
      from_status: existingSummary?.approval_status ?? null,
      to_status: 'AI Draft' as ApprovalStatus,
      note: 'Generated structured business summary and draft records from transcript.',
    },
  ].slice(-50);

  if (existingSummary) {
    try {
      await updateDoc(doc(db, 'callSummaries', sumId), {
        summaryText: clampKeepSpace(extraction.summary.summary_text || '', 6000),
        structuredSummary: sanitizeStructuredSummary(extraction.summary.structured_summary),
        approvalStatus: 'AI Draft',
        approvedBy: '',
        approvedAt: '',
        revisionHistory: revHistory,
        participantUid: callParticipantUid,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `callSummaries/${sumId}`);
    }
  } else {
    try {
      await setDoc(doc(db, 'callSummaries', sumId), {
        id: sumId,
        ownerUid: uid,
        participantUid: callParticipantUid,
        callId: call.id,
        summaryText: clampKeepSpace(extraction.summary.summary_text || '', 6000),
        structuredSummary: sanitizeStructuredSummary(extraction.summary.structured_summary),
        approvalStatus: 'AI Draft',
        approvedBy: '',
        approvedAt: '',
        revisionHistory: revHistory,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `callSummaries/${sumId}`);
    }
  }

  for (const r of existingDraftRecords) {
    if (r.call_id === call.id && r.approval_status === 'AI Draft') {
      try {
        await deleteDoc(doc(db, 'orders', r.id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `orders/${r.id}`);
      }
    }
  }
  for (const a of existingActions) {
    if (a.call_id === call.id) {
      try {
        await deleteDoc(doc(db, 'actionItems', a.id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `actionItems/${a.id}`);
      }
    }
  }

  const ops: BatchWriteOp[] = [];
  for (const rec of extraction.records) {
    const recId = sanitizeId(rec.id || makeClientId('rec'));
    ops.push({
      ref: doc(db, 'orders', recId),
      data: {
        id: recId,
        ownerUid: uid,
        participantUid: callParticipantUid,
        workspaceId: call.workspace_id || workspaceId,
        userId: sanitizeId(user.id),
        callId: call.id,
        projectId: call.project_id ? sanitizeId(call.project_id) : '',
        recordType: rec.record_type || 'Inquiry',
        title: clampStr(rec.title || rec.product_name || 'Business Discussion', 200) || 'Business Discussion',
        productName: clampStr(rec.product_name || '', 200),
        productSpecifications: clampStr(rec.product_specifications || '', 500),
        quantity: typeof rec.quantity === 'number' && rec.quantity >= 0 ? rec.quantity : null,
        unit: clampStr(rec.unit || '', 40),
        unitPrice: typeof rec.unit_price === 'number' && rec.unit_price >= 0 ? rec.unit_price : null,
        currency: clampStr(rec.currency || 'INR', 10) || 'INR',
        totalAmount: typeof rec.total_amount === 'number' && rec.total_amount >= 0 ? rec.total_amount : null,
        deliveryDate: clampStr(rec.delivery_date || '', 80),
        paymentTerms: clampStr(rec.payment_terms || '', 200),
        businessStatus: rec.business_status || 'Discussed',
        approvalStatus: 'AI Draft',
        uncertaintyNotes: clampStr(rec.uncertainty_notes || '', 1000),
        fulfillmentGroupId: '',
        fulfillmentStatus: '',
        buyerUserId: '',
        buyerName: '',
        sellerUserId: '',
        sellerName: '',
        sellerDeliveredAt: '',
        buyerConfirmedAt: '',
        referenceNumber: '',
        billGeneratedAt: '',
        sellerPricedAt: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  for (const act of extraction.action_items) {
    const actId = sanitizeId(act.id || makeClientId('act'));
    ops.push({
      ref: doc(db, 'actionItems', actId),
      data: {
        id: actId,
        ownerUid: uid,
        workspaceId: call.workspace_id || workspaceId,
        callId: call.id,
        projectId: call.project_id ? sanitizeId(call.project_id) : '',
        title: clampStr(act.title || 'Follow-up item', 240) || 'Follow-up item',
        description: clampStr(act.description || '', 1000),
        assignedTo: clampStr(act.assigned_to || user.name, 120),
        dueDate: clampStr(act.due_date || '', 80),
        status: 'Open',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  ops.push(
    buildAuditDoc({
      ownerUid: uid,
      workspaceId,
      actorName: actor.name,
      actorRole: actor.role,
      action: 'summary.generated',
      resourceType: 'CallSummary',
      resourceId: sumId,
      details: `Generated AI summary and ${extraction.records.length} draft record(s) for call with ${call.contact_name}.`,
    })
  );

  await commitInChunks(ops, 5, 'summary-extraction');
}

export async function updateRecordFs(
  workspaceId: string,
  actor: TeamMember,
  record: BusinessRecord,
  patch: Partial<BusinessRecord> & { action?: 'approve' }
): Promise<void> {
  if (!auth.currentUser) {
    await localJson(`/api/records/${encodeURIComponent(record.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    return;
  }
  const uid = getCurrentUid();
  if (record.approval_status === 'Approved') {
    throw new Error('This order item is already confirmed and locked.');
  }

  const nextQty = patch.quantity !== undefined ? patch.quantity : record.quantity;
  const nextUnitPrice = patch.unit_price !== undefined ? patch.unit_price : record.unit_price;
  let nextTotal = patch.total_amount !== undefined ? patch.total_amount : record.total_amount;
  if (patch.total_amount === undefined && typeof nextQty === 'number' && typeof nextUnitPrice === 'number') {
    nextTotal = roundMoney(nextQty * nextUnitPrice);
  }

  const nextApproval: ApprovalStatus =
    patch.action === 'approve'
      ? 'Approved'
      : record.approval_status === 'Edited After Approval'
        ? 'Edited After Approval'
        : 'Under Review';

  try {
    await updateDoc(doc(db, 'orders', record.id), {
      ...(patch.record_type ? { recordType: patch.record_type } : {}),
      ...(patch.title !== undefined ? { title: clampStr(patch.title, 200) || 'Trade Record' } : {}),
      ...(patch.product_name !== undefined ? { productName: clampStr(patch.product_name, 200) } : {}),
      ...(patch.product_specifications !== undefined
        ? { productSpecifications: clampStr(patch.product_specifications, 500) }
        : {}),
      quantity: typeof nextQty === 'number' && nextQty >= 0 ? nextQty : null,
      ...(patch.unit !== undefined ? { unit: clampStr(patch.unit, 40) } : {}),
      unitPrice: typeof nextUnitPrice === 'number' && nextUnitPrice >= 0 ? nextUnitPrice : null,
      ...(patch.currency !== undefined ? { currency: clampStr(patch.currency || 'INR', 10) } : {}),
      totalAmount: typeof nextTotal === 'number' && nextTotal >= 0 ? nextTotal : null,
      ...(patch.delivery_date !== undefined ? { deliveryDate: clampStr(patch.delivery_date, 80) } : {}),
      ...(patch.payment_terms !== undefined ? { paymentTerms: clampStr(patch.payment_terms, 200) } : {}),
      ...(patch.business_status ? { businessStatus: patch.business_status } : {}),
      ...(patch.uncertainty_notes !== undefined
        ? { uncertaintyNotes: clampStr(patch.uncertainty_notes, 1000) }
        : {}),
      ...(patch.project_id !== undefined
        ? { projectId: patch.project_id ? sanitizeId(patch.project_id) : '' }
        : {}),
      approvalStatus: nextApproval,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `orders/${record.id}`);
  }

  if (patch.project_id) {
    const linkId = makeClientId('link');
    await commitInChunks(
      [
        {
          ref: doc(db, 'projectCallLinks', linkId),
          data: {
            id: linkId,
            ownerUid: uid,
            workspaceId,
            projectId: patch.project_id,
            callId: record.call_id,
            createdAt: serverTimestamp(),
          },
        },
      ],
      5,
      'projectCallLinks'
    );
  }

  await commitInChunks(
    [
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: patch.action === 'approve' ? 'record.approved' : 'record.updated',
        resourceType: 'BusinessRecord',
        resourceId: record.id,
        details: `${patch.action === 'approve' ? 'Approved' : 'Updated'} record "${record.product_name || record.title}".`,
      }),
    ],
    5,
    'auditLogs'
  );
}

export async function updateSummaryFs(
  workspaceId: string,
  user: UserProfile,
  actor: TeamMember,
  snap: WorkspaceSnapshotData,
  summary: CallSummary,
  payload: {
    summary_text?: string;
    structured_summary?: StructuredSummary;
    action: 'save_edit' | 'mark_review' | 'approve';
    note?: string;
  }
): Promise<void> {
  if (!auth.currentUser) {
    await localJson(`/api/summaries/${encodeURIComponent(summary.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return;
  }
  const uid = getCurrentUid();
  if (summary.approval_status === 'Approved') {
    if (payload.action === 'approve') return;
    throw new Error('This order is already confirmed and locked.');
  }

  const now = new Date().toISOString();
  const prevStatus = summary.approval_status;
  const nextStatus: ApprovalStatus =
    payload.action === 'approve' ? 'Approved' : 'Under Review';

  const revEntry: ApprovalHistoryEntry = {
    timestamp: now,
    actor: actor.name,
    from_status: prevStatus,
    to_status: nextStatus,
    note:
      payload.note?.trim() ||
      (payload.action === 'approve'
        ? `Reviewed and approved by ${actor.name} (${actor.role}).`
        : `Edited during review by ${actor.name}.`),
  };

  try {
    await updateDoc(doc(db, 'callSummaries', summary.id), {
      ...(typeof payload.summary_text === 'string'
        ? { summaryText: clampKeepSpace(payload.summary_text, 6000) }
        : {}),
      ...(payload.structured_summary
        ? { structuredSummary: sanitizeStructuredSummary(payload.structured_summary) }
        : {}),
      approvalStatus: nextStatus,
      ...(payload.action === 'approve'
        ? {
            approvedBy: clampStr(actor.name, 120),
            approvedAt: clampStr(now, 64),
          }
        : {}),
      revisionHistory: [...summary.revision_history, revEntry].slice(-50),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `callSummaries/${summary.id}`);
  }

  if (payload.action === 'approve') {
    const call = snap.calls.find((c) => c.id === summary.call_id) ?? null;
    const callRecords = snap.records.filter((r) => r.call_id === summary.call_id);
    const groupId = callRecords[0]?.fulfillment_group_id || makeClientId('ordgrp');
    const contact = call?.contact_id
      ? snap.contacts.find((c) => c.id === call.contact_id) ?? null
      : null;

    const sellerWs =
      (contact?.linked_user_id
        ? snap.workspaces.find((w) => w.personaId === contact.linked_user_id)
        : undefined) ??
      snap.workspaces.find(
        (w) =>
          w.personaId !== user.id &&
          ((call?.contact_name && w.personaName.toLowerCase() === call.contact_name.toLowerCase()) ||
            (call?.contact_phone &&
              w.personaPhone &&
              w.personaPhone.replace(/\s+/g, '') === call.contact_phone.replace(/\s+/g, '')))
      ) ??
      null;

    const sellerDisplayName = sellerWs?.personaName || call?.contact_name || 'Seller';
    const sellerPersonaId = sellerWs?.personaId || '';

    if (call && sellerWs) {
      try {
        await updateDoc(doc(db, 'calls', call.id), {
          participantUserId: sellerPersonaId,
          participantWorkspaceId: sellerWs.id,
          updatedAt: serverTimestamp(),
        });
      } catch {
        // ignore if participant update restricted
      }
    }

    for (const rec of callRecords) {
      try {
        await updateDoc(doc(db, 'orders', rec.id), {
          approvalStatus: 'Approved',
          businessStatus:
            rec.business_status !== 'Delivered' && rec.business_status !== 'Cancelled'
              ? 'Ordered'
              : rec.business_status,
          fulfillmentGroupId: groupId,
          fulfillmentStatus: rec.fulfillment_status || 'awaiting_delivery',
          buyerUserId: sanitizeId(user.id),
          buyerName: clampStr(user.name, 120),
          sellerUserId: sellerPersonaId ? sanitizeId(sellerPersonaId) : '',
          sellerName: clampStr(sellerDisplayName, 120),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `orders/${rec.id}`);
      }
    }

    if (callRecords.length > 0) {
      const totalQty = callRecords.reduce((acc, r) => acc + (r.quantity ?? 0), 0);
      const primaryUnit = callRecords[0]?.unit || 'units';
      const itemsSummary = callRecords
        .map(
          (r) =>
            `${r.product_name || r.title}${
              r.quantity !== null ? ` (${r.quantity}${r.unit ? ` ${r.unit}` : ''})` : ''
            }`
        )
        .join(', ');
      const grandTotal = callRecords.reduce((acc, r) => acc + (r.total_amount ?? 0), 0);
      const deliveryDate = callRecords[0]?.delivery_date || 'stipulated time';

      const followOps: BatchWriteOp[] = [];

      if (
        !snap.notifications.some(
          (n) => n.fulfillment_group_id === groupId && n.type === 'order_awaiting_receipt'
        )
      ) {
        const buyerNotifId = makeClientId('notif');
        followOps.push({
          ref: doc(db, 'notifications', buyerNotifId),
          data: {
            id: buyerNotifId,
            ownerUid: uid,
            workspaceId: call?.workspace_id || workspaceId,
            userId: sanitizeId(user.id),
            type: 'order_awaiting_receipt',
            title: clampStr(`Order Placed with ${sellerDisplayName}`, 200),
            message: clampStr(
              `${itemsSummary}${totalQty > 0 ? ` · Total Qty: ${totalQty} ${primaryUnit}` : ''}${
                grandTotal > 0 ? ` · ₹${grandTotal.toLocaleString('en-IN')}` : ''
              }. Receive order by ${deliveryDate}.`,
              1000
            ),
            fulfillmentGroupId: groupId,
            projectId: call?.project_id || '',
            callId: summary.call_id,
            read: false,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        });
      }

      if (sellerWs) {
        const firstBuyerName = user.name.split(' ')[0].toLowerCase();
        let sellerProject =
          snap.projects.find(
            (p) =>
              p.workspace_id === sellerWs.id &&
              p.status === 'Active' &&
              (p.name.toLowerCase().includes(user.name.toLowerCase()) ||
                p.name.toLowerCase().includes(firstBuyerName) ||
                p.name.toLowerCase().includes('incoming orders'))
          ) ?? snap.projects.find((p) => p.workspace_id === sellerWs.id && p.status === 'Active');

        let sellerProjectId = sellerProject?.id || '';
        let sellerProjectName = sellerProject?.name || `Orders from ${user.name}`;

        if (!sellerProject) {
          sellerProjectId = makeClientId('proj');
          try {
            await setDoc(doc(db, 'projects', sellerProjectId), {
              id: sellerProjectId,
              ownerUid: uid,
              workspaceId: sellerWs.id,
              userId: sanitizeId(sellerPersonaId || uid),
              name: clampStr(sellerProjectName, 160),
              description: clampStr(
                `Approved customer orders received from ${user.name} (${user.business_name}).`,
                1000
              ),
              status: 'Active',
              notes: 'Deliver products within stipulated timeline and mark Finished once dispatched.',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } catch (err) {
            handleFirestoreError(err, OperationType.CREATE, `projects/${sellerProjectId}`);
          }
        }

        const alreadyMirrored = snap.records.some(
          (r) => r.workspace_id === sellerWs.id && r.fulfillment_group_id === groupId
        );
        if (!alreadyMirrored) {
          const mirroredCallId = sanitizeId(`order-${groupId}`);
          for (const rec of callRecords) {
            const mirrorRecId = makeClientId('rec');
            followOps.push({
              ref: doc(db, 'orders', mirrorRecId),
              data: {
                id: mirrorRecId,
                ownerUid: uid,
                participantUid: '',
                workspaceId: sellerWs.id,
                userId: sanitizeId(sellerPersonaId || uid),
                callId: mirroredCallId,
                projectId: sellerProjectId,
                recordType: rec.record_type || 'Order',
                title: clampStr(rec.title || rec.product_name || 'Order', 200),
                productName: clampStr(rec.product_name || '', 200),
                productSpecifications: clampStr(rec.product_specifications || '', 500),
                quantity: typeof rec.quantity === 'number' ? rec.quantity : null,
                unit: clampStr(rec.unit || '', 40),
                unitPrice: typeof rec.unit_price === 'number' ? rec.unit_price : null,
                currency: clampStr(rec.currency || 'INR', 10) || 'INR',
                totalAmount: typeof rec.total_amount === 'number' ? rec.total_amount : null,
                deliveryDate: clampStr(rec.delivery_date || '', 80),
                paymentTerms: clampStr(rec.payment_terms || '', 200),
                businessStatus: 'Ordered',
                approvalStatus: 'Approved',
                uncertaintyNotes: clampStr(rec.uncertainty_notes || '', 1000),
                fulfillmentGroupId: groupId,
                fulfillmentStatus: 'awaiting_delivery',
                buyerUserId: sanitizeId(user.id),
                buyerName: clampStr(user.name, 120),
                sellerUserId: sanitizeId(sellerPersonaId || uid),
                sellerName: clampStr(sellerDisplayName, 120),
                sellerDeliveredAt: '',
                buyerConfirmedAt: '',
                referenceNumber: clampStr(rec.reference_number || '', 120),
                billGeneratedAt: clampStr(rec.bill_generated_at || '', 64),
                sellerPricedAt: clampStr(rec.seller_priced_at || '', 64),
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              },
            });
          }

          const actId = makeClientId('act');
          followOps.push({
            ref: doc(db, 'actionItems', actId),
            data: {
              id: actId,
              ownerUid: uid,
              workspaceId: sellerWs.id,
              callId: mirroredCallId,
              projectId: sellerProjectId,
              title: clampStr(`Deliver order to ${user.name}: ${itemsSummary}`, 240),
              description: clampStr(
                `${callRecords.length} item(s)${totalQty > 0 ? ` · Total Qty: ${totalQty}` : ''}${
                  grandTotal > 0 ? ` · ₹${grandTotal.toLocaleString('en-IN')}` : ''
                } · Deliver by ${deliveryDate}.`,
                1000
              ),
              assignedTo: clampStr(sellerDisplayName, 120),
              dueDate: clampStr(callRecords[0]?.delivery_date || '', 80),
              status: 'Open',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            },
          });

          const sellerNotifId = makeClientId('notif');
          followOps.push({
            ref: doc(db, 'notifications', sellerNotifId),
            data: {
              id: sellerNotifId,
              ownerUid: uid,
              workspaceId: sellerWs.id,
              userId: sanitizeId(sellerPersonaId || uid),
              type: 'order_to_deliver',
              title: clampStr(`New Order to Deliver — ${user.name}`, 200),
              message: clampStr(
                `${itemsSummary}${totalQty > 0 ? ` (Total Qty: ${totalQty})` : ''} · Deliver by ${deliveryDate}. Open "${sellerProjectName}" to mark Finished.`,
                1000
              ),
              fulfillmentGroupId: groupId,
              projectId: sellerProjectId,
              callId: '',
              read: false,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            },
          });

          followOps.push(
            buildAuditDoc({
              ownerUid: uid,
              workspaceId: sellerWs.id,
              actorName: user.name,
              actorRole: 'Owner',
              action: 'order.received_in_project',
              resourceType: 'Project',
              resourceId: sellerProjectId,
              details: `Received approved order from ${user.name}: ${itemsSummary} (Group ${groupId}).`,
            })
          );
        }
      }

      if (followOps.length > 0) {
        await commitInChunks(followOps, 5, 'order-routing');
      }
    }
  }

  await commitInChunks(
    [
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: payload.action === 'approve' ? 'summary.approved' : 'summary.updated',
        resourceType: 'CallSummary',
        resourceId: summary.id,
        details: `${payload.action === 'approve' ? 'Approved' : 'Updated'} summary (${prevStatus} → ${nextStatus}).`,
      }),
    ],
    5,
    'auditLogs'
  );
}

export async function sellerPricingFs(
  workspaceId: string,
  actor: TeamMember,
  allRecords: BusinessRecord[],
  groupId: string,
  itemsInput: Array<{ id: string; unit_price?: number | null; total_amount?: number | null }>,
  referenceNumberInput?: string
): Promise<{ grandTotal: number; referenceNumber: string; billGeneratedAt: string }> {
  if (!auth.currentUser) {
    const res = await localJson<{
      grand_total?: number;
      reference_number?: string;
      bill_generated_at?: string;
    }>(`/api/orders/${encodeURIComponent(groupId)}/seller-pricing`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: itemsInput,
        ...(typeof referenceNumberInput === 'string'
          ? { reference_number: referenceNumberInput }
          : {}),
      }),
    });
    return {
      grandTotal: res.grand_total ?? 0,
      referenceNumber: res.reference_number ?? '',
      billGeneratedAt: res.bill_generated_at ?? new Date().toISOString(),
    };
  }
  const uid = getCurrentUid();
  const allGroupRecords = allRecords.filter((r) => r.fulfillment_group_id === groupId);
  if (allGroupRecords.length === 0) throw new Error('Order group not found.');

  const targetRecords = allGroupRecords.filter((r) => r.workspace_id === workspaceId);
  const sellerRecords = targetRecords.length > 0 ? targetRecords : allGroupRecords;
  const otherRecords = allGroupRecords.filter((r) => r.workspace_id !== workspaceId);

  const now = new Date().toISOString();
  const refStr =
    typeof referenceNumberInput === 'string'
      ? clampStr(referenceNumberInput, 120)
      : sellerRecords[0]?.reference_number || '';

  const matchedOtherIds = new Set<string>();
  let grandTotal = 0;

  for (let idx = 0; idx < sellerRecords.length; idx++) {
    const rec = sellerRecords[idx];
    const patch = itemsInput.find((p) => p.id === rec.id) ?? itemsInput[idx];

    let unitPrice = rec.unit_price;
    let totalAmount = rec.total_amount;

    if (patch) {
      const hasTotal =
        typeof patch.total_amount === 'number' && Number.isFinite(patch.total_amount) && patch.total_amount >= 0;
      const hasUnit =
        typeof patch.unit_price === 'number' && Number.isFinite(patch.unit_price) && patch.unit_price >= 0;

      if (hasTotal) {
        totalAmount = roundMoney(patch.total_amount!);
        if (hasUnit) {
          unitPrice = roundMoney(patch.unit_price!);
        } else if (typeof rec.quantity === 'number' && rec.quantity > 0) {
          unitPrice = roundMoney(totalAmount / rec.quantity);
        }
      } else if (hasUnit) {
        unitPrice = roundMoney(patch.unit_price!);
        if (typeof rec.quantity === 'number' && rec.quantity >= 0) {
          totalAmount = roundMoney(rec.quantity * unitPrice);
        }
      } else if (patch.total_amount === null && patch.unit_price === null) {
        unitPrice = null;
        totalAmount = null;
      }
    }

    if (typeof totalAmount === 'number') {
      grandTotal = roundMoney(grandTotal + totalAmount);
    }

    try {
      await updateDoc(doc(db, 'orders', rec.id), {
        unitPrice: unitPrice ?? null,
        totalAmount: totalAmount ?? null,
        sellerPricedAt: now,
        billGeneratedAt: now,
        ...(typeof referenceNumberInput === 'string' ? { referenceNumber: refStr } : {}),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `orders/${rec.id}`);
    }

    const counterpart =
      otherRecords.find(
        (o) =>
          !matchedOtherIds.has(o.id) &&
          o.product_name === rec.product_name &&
          o.quantity === rec.quantity &&
          o.unit === rec.unit
      ) ??
      (otherRecords[idx] && !matchedOtherIds.has(otherRecords[idx].id) ? otherRecords[idx] : undefined);

    if (counterpart) {
      matchedOtherIds.add(counterpart.id);
      try {
        await updateDoc(doc(db, 'orders', counterpart.id), {
          unitPrice: unitPrice ?? null,
          totalAmount: totalAmount ?? null,
          sellerPricedAt: now,
          billGeneratedAt: now,
          ...(typeof referenceNumberInput === 'string' ? { referenceNumber: refStr } : {}),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `orders/${counterpart.id}`);
      }
    }
  }

  await commitInChunks(
    [
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'order.bill_generated',
        resourceType: 'BusinessRecord',
        resourceId: groupId,
        details: `Entered item costs and generated bill totaling ₹${grandTotal.toLocaleString('en-IN')}${
          refStr ? ` (Ref/PNR: ${refStr})` : ''
        }.`,
      }),
    ],
    5,
    'auditLogs'
  );

  return { grandTotal, referenceNumber: refStr, billGeneratedAt: now };
}

export async function updateOrderReferenceFs(
  workspaceId: string,
  actor: TeamMember,
  allRecords: BusinessRecord[],
  groupId: string,
  referenceNumber: string
): Promise<void> {
  if (!auth.currentUser) {
    await localJson(`/api/orders/${encodeURIComponent(groupId)}/reference`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference_number: referenceNumber }),
    });
    return;
  }
  const uid = getCurrentUid();
  const groupRecords = allRecords.filter((r) => r.fulfillment_group_id === groupId);
  if (groupRecords.length === 0) throw new Error('Order group not found.');
  const cleanRef = clampStr(referenceNumber, 120);

  for (const r of groupRecords) {
    try {
      await updateDoc(doc(db, 'orders', r.id), {
        referenceNumber: cleanRef,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `orders/${r.id}`);
    }
  }

  await commitInChunks(
    [
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'order.reference_updated',
        resourceType: 'BusinessRecord',
        resourceId: groupId,
        details: cleanRef
          ? `Updated order reference/PNR number to "${cleanRef}".`
          : 'Cleared order reference/PNR number.',
      }),
    ],
    5,
    'auditLogs'
  );
}

export async function sellerFinishFs(
  workspaceId: string,
  user: UserProfile,
  actor: TeamMember,
  snap: WorkspaceSnapshotData,
  groupId: string,
  options?: {
    items?: Array<{ id: string; unit_price?: number | null; total_amount?: number | null }>;
    reference_number?: string;
  }
): Promise<{ grandTotal: number; referenceNumber: string }> {
  if (!auth.currentUser) {
    const res = await localJson<{ grand_total?: number; reference_number?: string }>(
      `/api/orders/${encodeURIComponent(groupId)}/seller-finish`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(options ?? {}),
      }
    );
    return {
      grandTotal: res.grand_total ?? 0,
      referenceNumber: res.reference_number ?? '',
    };
  }
  const uid = getCurrentUid();
  let pricedTotal = 0;
  let refNumber = '';
  if (options?.items || typeof options?.reference_number === 'string') {
    const res = await sellerPricingFs(
      workspaceId,
      actor,
      snap.records,
      groupId,
      options.items ?? [],
      options.reference_number
    );
    pricedTotal = res.grandTotal;
    refNumber = res.referenceNumber;
  }

  const groupRecords = snap.records.filter((r) => r.fulfillment_group_id === groupId);
  if (groupRecords.length === 0) throw new Error('Order group not found.');

  const now = new Date().toISOString();
  const sellerRecords = groupRecords.filter((r) => r.workspace_id === workspaceId);
  const effectiveList = sellerRecords.length > 0 ? sellerRecords : groupRecords;
  const computedTotal =
    pricedTotal > 0
      ? pricedTotal
      : roundMoney(
          effectiveList.reduce(
            (sum, r) => sum + (typeof r.total_amount === 'number' ? r.total_amount : 0),
            0
          )
        );
  const finalRef = refNumber || effectiveList[0]?.reference_number || '';

  for (const r of groupRecords) {
    try {
      await updateDoc(doc(db, 'orders', r.id), {
        fulfillmentStatus: 'delivered_by_seller',
        sellerDeliveredAt: now,
        billGeneratedAt: r.bill_generated_at || now,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `orders/${r.id}`);
    }
  }

  const itemsSummary = effectiveList
    .map(
      (r) =>
        `${r.product_name || r.title}${
          r.quantity !== null ? ` (${r.quantity}${r.unit ? ` ${r.unit}` : ''})` : ''
        }`
    )
    .join(', ');

  const ops: BatchWriteOp[] = [];
  const sample = effectiveList[0];
  const buyerRecord = groupRecords.find((r) => r.workspace_id !== workspaceId);
  const buyerWsId = buyerRecord?.workspace_id || workspaceId;
  const buyerUserId = sample?.buyer_user_id || '';
  const buyerName = sample?.buyer_name || 'Buyer';

  // Mark seller's order_to_deliver notification as read
  for (const n of snap.notifications) {
    if (n.fulfillment_group_id === groupId && n.type === 'order_to_deliver' && !n.read) {
      try {
        await updateDoc(doc(db, 'notifications', n.id), { read: true, updatedAt: serverTimestamp() });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `notifications/${n.id}`);
      }
    }
  }

  // Mark seller's mirrored action items as Done
  for (const a of snap.actionItems) {
    if (a.workspace_id === workspaceId && a.call_id === `order-${groupId}` && a.status !== 'Done') {
      try {
        await updateDoc(doc(db, 'actionItems', a.id), { status: 'Done', updatedAt: serverTimestamp() });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `actionItems/${a.id}`);
      }
    }
  }

  const buyerNotifId = makeClientId('notif');
  ops.push({
    ref: doc(db, 'notifications', buyerNotifId),
    data: {
      id: buyerNotifId,
      ownerUid: uid,
      workspaceId: buyerWsId,
      userId: sanitizeId(buyerUserId || uid),
      type: 'order_delivered',
      title: clampStr(`Product Delivered by ${user.name}`, 200),
      message: clampStr(
        `${itemsSummary} delivered${
          computedTotal > 0 ? ` · Bill Total: ₹${computedTotal.toLocaleString('en-IN')}` : ''
        }${finalRef ? ` · Ref/PNR: ${finalRef}` : ''}. Please hand over cash & click Finish to confirm receipt.`,
        1000
      ),
      fulfillmentGroupId: groupId,
      projectId: buyerRecord?.project_id || '',
      callId: buyerRecord?.call_id || '',
      read: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    },
  });

  ops.push(
    buildAuditDoc({
      ownerUid: uid,
      workspaceId,
      actorName: actor.name,
      actorRole: actor.role,
      action: 'order.seller_delivered',
      resourceType: 'BusinessRecord',
      resourceId: groupId,
      details: `Marked order delivered to ${buyerName}${
        computedTotal > 0 ? ` · Bill ₹${computedTotal.toLocaleString('en-IN')}` : ''
      }${finalRef ? ` · Ref/PNR ${finalRef}` : ''}: ${itemsSummary}.`,
    })
  );

  await commitInChunks(ops, 5, 'seller-finish');
  return { grandTotal: computedTotal, referenceNumber: finalRef };
}

export async function buyerFinishFs(
  workspaceId: string,
  user: UserProfile,
  actor: TeamMember,
  snap: WorkspaceSnapshotData,
  groupId: string
): Promise<void> {
  if (!auth.currentUser) {
    await localJson(`/api/orders/${encodeURIComponent(groupId)}/buyer-finish`, {
      method: 'POST',
    });
    return;
  }
  const uid = getCurrentUid();
  const groupRecords = snap.records.filter((r) => r.fulfillment_group_id === groupId);
  if (groupRecords.length === 0) throw new Error('Order group not found.');

  const now = new Date().toISOString();
  for (const r of groupRecords) {
    if (r.fulfillment_status === 'completed') continue;
    try {
      await updateDoc(doc(db, 'orders', r.id), {
        fulfillmentStatus: 'completed',
        businessStatus: 'Delivered',
        approvalStatus: 'Approved',
        buyerConfirmedAt: now,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `orders/${r.id}`);
    }
  }

  for (const n of snap.notifications) {
    if (
      n.fulfillment_group_id === groupId &&
      (n.type === 'order_delivered' || n.type === 'order_awaiting_receipt') &&
      !n.read
    ) {
      try {
        await updateDoc(doc(db, 'notifications', n.id), { read: true, updatedAt: serverTimestamp() });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `notifications/${n.id}`);
      }
    }
  }

  const buyerRecords = groupRecords.filter((r) => r.workspace_id === workspaceId);
  const sample = buyerRecords[0] ?? groupRecords[0];
  const sellerRecord = groupRecords.find((r) => r.workspace_id !== workspaceId);
  const sellerWsId = sellerRecord?.workspace_id || workspaceId;
  const itemsSummary = (buyerRecords.length > 0 ? buyerRecords : groupRecords)
    .map(
      (r) =>
        `${r.product_name || r.title}${
          r.quantity !== null ? ` (${r.quantity}${r.unit ? ` ${r.unit}` : ''})` : ''
        }`
    )
    .join(', ');

  const sellerNotifId = makeClientId('notif');
  await commitInChunks(
    [
      {
        ref: doc(db, 'notifications', sellerNotifId),
        data: {
          id: sellerNotifId,
          ownerUid: uid,
          workspaceId: sellerWsId,
          userId: sanitizeId(sample?.seller_user_id || uid),
          type: 'order_completed',
          title: clampStr(`Order Settled — ${user.name}`, 200),
          message: clampStr(
            `${user.name} confirmed delivery & cash settlement for ${itemsSummary}. Entered into system.`,
            1000
          ),
          fulfillmentGroupId: groupId,
          projectId: sellerRecord?.project_id || '',
          callId: '',
          read: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      },
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'order.buyer_completed',
        resourceType: 'BusinessRecord',
        resourceId: groupId,
        details: `Buyer confirmed delivery & cash payment; order entered into system: ${itemsSummary}.`,
      }),
    ],
    5,
    'buyer-finish'
  );
}

export async function importRecordsFs(
  workspaceId: string,
  user: UserProfile,
  actor: TeamMember,
  rows: Array<{
    title?: string;
    product_name?: string;
    product_specifications?: string;
    quantity?: number | null;
    unit?: string;
    unit_price?: number | null;
    total_amount?: number | null;
    currency?: string;
    delivery_date?: string;
    payment_terms?: string;
    record_type?: BusinessRecord['record_type'];
    business_status?: BusinessStatus;
  }>
): Promise<number> {
  if (!auth.currentUser) {
    const res = await localJson<{ imported_count?: number }>('/api/records/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rows }),
    });
    return res.imported_count ?? rows.length;
  }
  const uid = getCurrentUid();
  if (rows.length === 0) return 0;

  const callId = makeClientId('call-imp');
  const now = new Date().toISOString();
  try {
    await setDoc(doc(db, 'calls', callId), {
      id: callId,
      ownerUid: uid,
      participantUid: '',
      workspaceId,
      participantWorkspaceId: '',
      callerId: sanitizeId(user.id),
      callerName: clampStr(user.name, 120),
      participantUserId: '',
      contactId: '',
      contactName: 'CSV Import',
      contactPhone: '',
      contactBusiness: 'Bulk Imported Trade Ledger',
      roomCode: makeRoomCode(),
      startedAt: now,
      endedAt: now,
      scheduledAt: '',
      reminderMinutes: 15,
      durationSeconds: 0,
      callStatus: 'completed',
      sourceLanguage: validLang(user.preferred_language, 'en'),
      targetLanguage: validLang(user.preferred_language, 'en'),
      autoDetectLanguage: false,
      consentTranscription: false,
      projectId: '',
      topic: 'Imported CSV records',
      recordingUrl: '',
      recordingDurationSeconds: 0,
      participantRecordingUrl: '',
      participantRecordingDurationSeconds: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `calls/${callId}`);
  }

  const ops: BatchWriteOp[] = [];
  const validRows = rows.slice(0, 100);
  for (const row of validRows) {
    const qty = typeof row.quantity === 'number' && Number.isFinite(row.quantity) && row.quantity >= 0 ? row.quantity : null;
    const rate = typeof row.unit_price === 'number' && Number.isFinite(row.unit_price) && row.unit_price >= 0 ? row.unit_price : null;
    const total =
      typeof row.total_amount === 'number' && Number.isFinite(row.total_amount) && row.total_amount >= 0
        ? row.total_amount
        : qty !== null && rate !== null
          ? roundMoney(qty * rate)
          : null;
    const id = makeClientId('rec');
    ops.push({
      ref: doc(db, 'orders', id),
      data: {
        id,
        ownerUid: uid,
        participantUid: '',
        workspaceId,
        userId: sanitizeId(user.id),
        callId,
        projectId: '',
        recordType: row.record_type || 'Order',
        title: clampStr(row.title || row.product_name || 'Imported Trade Record', 200) || 'Imported Trade Record',
        productName: clampStr(row.product_name || row.title || '', 200),
        productSpecifications: clampStr(row.product_specifications || '', 500),
        quantity: qty,
        unit: clampStr(row.unit || '', 40),
        unitPrice: rate,
        currency: clampStr(row.currency || 'INR', 10) || 'INR',
        totalAmount: total,
        deliveryDate: clampStr(row.delivery_date || '', 80),
        paymentTerms: clampStr(row.payment_terms || '', 200),
        businessStatus: row.business_status || 'Agreed',
        approvalStatus: 'Under Review',
        uncertaintyNotes: 'Imported via CSV — review details before final approval.',
        fulfillmentGroupId: '',
        fulfillmentStatus: '',
        buyerUserId: '',
        buyerName: '',
        sellerUserId: '',
        sellerName: '',
        sellerDeliveredAt: '',
        buyerConfirmedAt: '',
        referenceNumber: '',
        billGeneratedAt: '',
        sellerPricedAt: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    });
  }

  ops.push(
    buildAuditDoc({
      ownerUid: uid,
      workspaceId,
      actorName: actor.name,
      actorRole: actor.role,
      action: 'records.imported_csv',
      resourceType: 'BusinessRecord',
      resourceId: callId,
      details: `Imported ${validRows.length} trade record(s) from CSV.`,
    })
  );

  await commitInChunks(ops, 5, 'orders-import');
  return validRows.length;
}

export async function deleteCallFs(
  workspaceId: string,
  actor: TeamMember,
  snap: WorkspaceSnapshotData,
  call: CallSession
): Promise<void> {
  if (!auth.currentUser) {
    await localJson(`/api/calls/${encodeURIComponent(call.id)}`, { method: 'DELETE' });
    return;
  }
  const uid = getCurrentUid();
  for (const t of snap.transcripts.filter((x) => x.call_id === call.id)) {
    try {
      await deleteDoc(doc(db, 'callTranscripts', t.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `callTranscripts/${t.id}`);
    }
  }
  for (const s of snap.summaries.filter((x) => x.call_id === call.id)) {
    try {
      await deleteDoc(doc(db, 'callSummaries', s.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `callSummaries/${s.id}`);
    }
  }
  for (const r of snap.records.filter((x) => x.call_id === call.id)) {
    try {
      await deleteDoc(doc(db, 'orders', r.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `orders/${r.id}`);
    }
  }
  for (const a of snap.actionItems.filter((x) => x.call_id === call.id)) {
    try {
      await deleteDoc(doc(db, 'actionItems', a.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `actionItems/${a.id}`);
    }
  }
  for (const l of snap.projectCallLinks.filter((x) => x.call_id === call.id)) {
    try {
      await deleteDoc(doc(db, 'projectCallLinks', l.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `projectCallLinks/${l.id}`);
    }
  }
  try {
    await deleteDoc(doc(db, 'calls', call.id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `calls/${call.id}`);
  }
  if (call.room_code) {
    try {
      await deleteDoc(doc(db, 'roomInvites', call.room_code));
    } catch {
      // ignore if room invite was not created
    }
  }
  await commitInChunks(
    [
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'call.deleted',
        resourceType: 'CallSession',
        resourceId: call.id,
        details: `Deleted call with ${call.contact_name} and associated records.`,
      }),
    ],
    5,
    'auditLogs'
  );
}

export async function toggleActionItemFs(item: ActionItem): Promise<void> {
  const nextStatus = item.status === 'Done' ? 'Open' : 'Done';
  if (!auth.currentUser) {
    await localJson(`/api/action-items/${encodeURIComponent(item.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: nextStatus }),
    });
    return;
  }
  try {
    await updateDoc(doc(db, 'actionItems', item.id), {
      status: nextStatus,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `actionItems/${item.id}`);
  }
}

export async function markNotificationReadFs(notifId: string): Promise<void> {
  if (!auth.currentUser) {
    await localJson(`/api/notifications/${encodeURIComponent(notifId)}/read`, {
      method: 'PATCH',
    });
    return;
  }
  try {
    await updateDoc(doc(db, 'notifications', notifId), {
      read: true,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `notifications/${notifId}`);
  }
}

export async function logBatchTranslationAuditFs(
  workspaceId: string,
  actor: TeamMember,
  count: number,
  source: string,
  target: string
): Promise<void> {
  if (!auth.currentUser) return;
  const uid = getCurrentUid();
  await commitInChunks(
    [
      buildAuditDoc({
        ownerUid: uid,
        workspaceId,
        actorName: actor.name,
        actorRole: actor.role,
        action: 'translate.batch',
        resourceType: 'BatchTranslation',
        resourceId: makeClientId('batch'),
        details: `Batch-translated ${count} lines (${source} → ${target}).`,
      }),
    ],
    5,
    'auditLogs'
  );
}
