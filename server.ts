import 'dotenv/config';
import crypto from 'crypto';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { WebSocketServer, WebSocket } from 'ws';
import {
  RECORDINGS_DIR,
  appendAuditLog,
  createId,
  readDb,
  trackUsage,
  writeDb,
  type DatabaseSchema,
} from './server/db.ts';
import {
  answerBusinessAssistantQuery,
  batchTranslateTexts,
  connectLiveTranslateSession,
  detectTextLanguage,
  generateCallBusinessIntelligence,
  isGeminiConfigured,
  parseVoiceCallIntent,
  synthesizeTranslatedSpeech,
  transcribeBusinessAudio,
  translateBusinessUtterance,
} from './server/gemini.ts';
import { createRateLimiter, getClientKey, getRateLimitSnapshot } from './server/rateLimit.ts';
import type {
  ApprovalStatus,
  BusinessRecord,
  BusinessStatus,
  CallSession,
  CallSummary,
  CallTranscriptSegment,
  DocumentTemplate,
  LanguageOrAuto,
  Project,
  SupportedLanguage,
  TeamMember,
  UserProfile,
  UserRole,
  WorkspaceOrg,
} from './src/types.ts';

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_LANGUAGES = new Set<SupportedLanguage>(['en', 'ta', 'hi']);
const ALLOWED_ROLES = new Set<UserRole>(['Owner', 'Manager', 'Operator', 'Viewer']);

function isValidLanguage(value: unknown): value is SupportedLanguage {
  return typeof value === 'string' && ALLOWED_LANGUAGES.has(value as SupportedLanguage);
}

function isValidLanguageOrAuto(value: unknown): value is LanguageOrAuto {
  return value === 'auto' || isValidLanguage(value);
}

function getErrorStatus(err: unknown): number {
  if (err && typeof err === 'object' && 'statusCode' in err) {
    const code = (err as { statusCode?: unknown }).statusCode;
    if (typeof code === 'number') return code;
  }
  return 500;
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return 'Unexpected server error';
}

function sanitizeIdForFile(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '');
}

function resolveRecordingPath(callId: string, ext: string): string {
  const safeId = sanitizeIdForFile(callId);
  const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'webm';
  const resolvedBase = path.resolve(RECORDINGS_DIR);
  const candidate = path.resolve(resolvedBase, `${safeId}.${safeExt}`);
  if (!candidate.startsWith(resolvedBase + path.sep)) {
    throw new Error('Invalid recording path');
  }
  return candidate;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function resolveParticipantUser(
  db: DatabaseSchema,
  callerId: string,
  contactId: string | null,
  contactName: string,
  contactPhone: string
): UserProfile | null {
  const contact = contactId ? db.contacts.find((c) => c.id === contactId) ?? null : null;
  if (contact?.linked_user_id) {
    const linked = db.users.find((u) => u.id === contact.linked_user_id);
    if (linked && linked.id !== callerId) return linked;
  }
  const normalizedPhone = contactPhone.replace(/\s+/g, '');
  const normalizedName = contactName.trim().toLowerCase();
  return (
    db.users.find(
      (u) =>
        u.id !== callerId &&
        ((normalizedName && u.name.toLowerCase() === normalizedName) ||
          (normalizedPhone && u.phone && u.phone.replace(/\s+/g, '') === normalizedPhone))
    ) ?? null
  );
}

function getActiveContext(req: Request, db: DatabaseSchema): {
  user: UserProfile;
  workspace: WorkspaceOrg;
  member: TeamMember;
} {
  const userHeader = typeof req.headers['x-user-id'] === 'string' ? req.headers['x-user-id'].trim() : '';
  const wsHeader = typeof req.headers['x-workspace-id'] === 'string' ? req.headers['x-workspace-id'].trim() : '';
  const memHeader = typeof req.headers['x-member-id'] === 'string' ? req.headers['x-member-id'].trim() : '';

  const user = db.users.find((u) => u.id === userHeader) ?? db.users[0];
  const userWorkspaces = db.workspaces.filter((w) => w.owner_id === user.id);
  const availableWorkspaces = userWorkspaces.length > 0 ? userWorkspaces : db.workspaces;

  const workspace =
    availableWorkspaces.find((w) => w.id === wsHeader) ?? availableWorkspaces[0];

  const workspaceMembers = db.team_members.filter((m) => m.workspace_id === workspace.id);
  const member =
    workspaceMembers.find((m) => m.id === memHeader) ??
    workspaceMembers[0] ??
    db.team_members[0];

  return { user, workspace, member };
}

function requireRole(
  member: TeamMember,
  allowed: UserRole[],
  res: Response,
  actionLabel = 'perform this action'
): boolean {
  if (!allowed.includes(member.role)) {
    res.status(403).json({
      error: `Role "${member.role}" does not have permission to ${actionLabel}. Switch to an authorized team role in Settings > Team & Workspaces.`,
    });
    return false;
  }
  return true;
}

function canAccessWorkspaceRecord(
  recordWorkspaceId: string | null | undefined,
  activeWorkspaceId: string
): boolean {
  return !recordWorkspaceId || recordWorkspaceId === activeWorkspaceId;
}

function isCallOwnerOrCaller(
  call: CallSession,
  userId: string,
  workspaceId: string
): boolean {
  return !call.workspace_id || call.workspace_id === workspaceId || call.caller_id === userId;
}

function canAccessCall(
  db: DatabaseSchema,
  call: CallSession,
  userId: string,
  workspaceId: string
): boolean {
  if (isCallOwnerOrCaller(call, userId, workspaceId)) return true;
  if (call.participant_workspace_id === workspaceId || call.participant_user_id === userId) {
    return true;
  }
  const wsProjectIds = new Set(
    db.projects.filter((p) => !p.workspace_id || p.workspace_id === workspaceId).map((p) => p.id)
  );
  return db.project_call_links.some((l) => l.call_id === call.id && wsProjectIds.has(l.project_id));
}

function createLiveKitToken(roomName: string, identity: string, name: string): string | null {
  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;
  if (!apiKey || !apiSecret) return null;

  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      iss: apiKey,
      sub: identity,
      name,
      nbf: now - 5,
      exp: now + 3600,
      video: {
        roomJoin: true,
        room: roomName,
        canPublish: true,
        canSubscribe: true,
      },
    })
  ).toString('base64url');

  const signature = crypto
    .createHmac('sha256', apiSecret)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${signature}`;
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use(express.json({ limit: '25mb' }));

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
  const liveWss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });

  // Active call rooms: roomCode -> Set of sockets with participant metadata
  interface RoomClient {
    ws: WebSocket;
    roomCode: string;
    role: 'caller' | 'participant';
    name: string;
    clientId: string;
  }
  const rooms = new Map<string, Set<RoomClient>>();

  function broadcastToRoom(
    roomCode: string,
    payload: unknown,
    excludeWs?: WebSocket,
    excludeClientId?: string,
    targetClientId?: string
  ) {
    const clients = rooms.get(roomCode);
    if (!clients) return;
    const raw = JSON.stringify(payload);
    for (const client of clients) {
      if (targetClientId && client.clientId !== targetClientId) {
        continue;
      }
      if (
        client.ws !== excludeWs &&
        (!excludeClientId || client.clientId !== excludeClientId) &&
        client.ws.readyState === WebSocket.OPEN
      ) {
        client.ws.send(raw);
      }
    }
  }

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
    if (url.pathname === '/ws/call') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } else if (url.pathname === '/ws/live-translate') {
      liveWss.handleUpgrade(request, socket, head, (ws) => {
        liveWss.emit('connection', ws, request);
      });
    } else {
      const protocolHeader = request.headers['sec-websocket-protocol'];
      const protocols = Array.isArray(protocolHeader)
        ? protocolHeader
        : typeof protocolHeader === 'string'
          ? protocolHeader.split(',').map((p) => p.trim())
          : [];
      if (protocols.includes('vite-hmr') || protocols.includes('vite-ping')) {
        return;
      }
      socket.destroy();
    }
  });

  wss.on('connection', (ws, request) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
    const roomCode = (url.searchParams.get('room') ?? '').trim().toUpperCase();
    const roleParam = url.searchParams.get('role') === 'participant' ? 'participant' : 'caller';
    const nameParam = (url.searchParams.get('name') ?? 'Participant').slice(0, 80);
    const clientIdParam =
      (url.searchParams.get('clientId') ?? '').slice(0, 80) || createId('peer');

    if (!roomCode) {
      ws.close(1008, 'Room code required');
      return;
    }

    const clientInfo: RoomClient = {
      ws,
      roomCode,
      role: roleParam,
      name: nameParam,
      clientId: clientIdParam,
    };

    if (!rooms.has(roomCode)) {
      rooms.set(roomCode, new Set());
    }
    rooms.get(roomCode)!.add(clientInfo);

    const peers = Array.from(rooms.get(roomCode)!).map((c) => ({
      clientId: c.clientId,
      role: c.role,
      name: c.name,
    }));

    broadcastToRoom(roomCode, {
      type: 'room:presence',
      peers,
    });

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString()) as {
          type?: string;
          payload?: unknown;
          targetClientId?: string;
          sdp?: unknown;
          candidate?: unknown;
          state?: unknown;
        };
        if (msg.type === 'call:ended') {
          broadcastToRoom(roomCode, { type: 'call:ended', payload: msg.payload }, ws);
        } else if (
          msg.type === 'rtc:offer' ||
          msg.type === 'rtc:answer' ||
          msg.type === 'rtc:ice-candidate' ||
          msg.type === 'rtc:state'
        ) {
          broadcastToRoom(
            roomCode,
            {
              type: msg.type,
              fromClientId: clientInfo.clientId,
              fromRole: clientInfo.role,
              fromName: clientInfo.name,
              sdp: msg.sdp,
              candidate: msg.candidate,
              state: msg.state,
            },
            ws,
            undefined,
            typeof msg.targetClientId === 'string' ? msg.targetClientId : undefined
          );
        }
      } catch {
        // Ignore malformed socket frames
      }
    });

    ws.on('close', () => {
      const set = rooms.get(roomCode);
      if (set) {
        set.delete(clientInfo);
        if (set.size === 0) {
          rooms.delete(roomCode);
        } else {
          const remaining = Array.from(set).map((c) => ({
            clientId: c.clientId,
            role: c.role,
            name: c.name,
          }));
          broadcastToRoom(roomCode, { type: 'room:presence', peers: remaining });
        }
      }
    });
  });

  liveWss.on('connection', async (clientWs, request) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
    const callId = url.searchParams.get('callId') ?? '';
    const speakerRole = url.searchParams.get('role') === 'participant' ? 'participant' : 'caller';
    const speakerName = (url.searchParams.get('speakerName') ?? 'Speaker').slice(0, 80);
    const sourceParam = url.searchParams.get('source');
    const targetParam = url.searchParams.get('target');
    const clientIdParam = (url.searchParams.get('clientId') ?? '').slice(0, 80) || undefined;

    const db = readDb();
    const dbCall = db.calls.find((c) => c.id === callId);
    const fallbackRoomCode = (url.searchParams.get('roomCode') ?? '').trim().toUpperCase();
    const fallbackContactName = (url.searchParams.get('contactName') ?? 'Trade Partner').slice(0, 120);
    const fallbackContactBusiness = (url.searchParams.get('contactBusiness') ?? '').slice(0, 160);
    const fallbackStartedAt = url.searchParams.get('startedAt') ?? new Date().toISOString();
    const call: CallSession | null =
      dbCall ??
      (callId && fallbackRoomCode
        ? {
            id: callId,
            caller_id: 'firestore',
            workspace_id: 'firestore',
            contact_id: null,
            contact_name: fallbackContactName,
            contact_phone: '',
            contact_business: fallbackContactBusiness,
            room_code: fallbackRoomCode,
            started_at: fallbackStartedAt,
            ended_at: null,
            duration_seconds: 0,
            call_status: 'active',
            source_language: isValidLanguage(sourceParam) ? sourceParam : 'en',
            target_language: isValidLanguage(targetParam) ? targetParam : 'en',
            consent_transcription: url.searchParams.get('consent') !== 'false',
            project_id: null,
            created_at: fallbackStartedAt,
          }
        : null);

    if (!call || !isValidLanguage(sourceParam) || !isValidLanguage(targetParam)) {
      clientWs.close(1008, 'Valid callId, source, and target language required');
      return;
    }

    let inputBuffer = '';
    let outputBuffer = '';
    let turnStartMs = Date.now();
    let closed = false;
    let session: Awaited<ReturnType<typeof connectLiveTranslateSession>> | null = null;

    const sendToSenderAndPeers = (payload: unknown) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
      broadcastToRoom(call.room_code, payload, undefined, clientIdParam);
    };

    const mergeChunk = (prev: string, chunk: string) => {
      if (!prev) return chunk;
      if (chunk.startsWith(prev)) return chunk;
      return prev + chunk;
    };

    const flushCompletedTurn = async () => {
      const textIn = inputBuffer.trim();
      let textOut = outputBuffer.trim();
      const latency = Math.max(0, Date.now() - turnStartMs);
      inputBuffer = '';
      outputBuffer = '';
      turnStartMs = Date.now();

      if (!textIn && !textOut) return;
      if (textIn && !textOut) {
        try {
          const tr = await translateBusinessUtterance({
            text: textIn,
            sourceLanguage: sourceParam,
            targetLanguage: targetParam,
            businessContext: `${call.contact_business || 'Trade conversation'} (${call.contact_name})`,
          });
          textOut = tr.translatedText;
        } catch {
          textOut = textIn;
        }
      }

      const latestDb = readDb();
      const latestDbCall = latestDb.calls.find((c) => c.id === call.id);
      const effectiveCall = latestDbCall ?? call;

      const segment: CallTranscriptSegment = {
        id: createId('tr'),
        call_id: effectiveCall.id,
        speaker_role: speakerRole,
        speaker_name: speakerName,
        source_language: sourceParam,
        target_language: targetParam,
        transcript_text: textIn || textOut,
        translated_text: textOut || textIn,
        timestamp_seconds: Math.max(
          0,
          Math.round((Date.now() - new Date(effectiveCall.started_at).getTime()) / 1000)
        ),
        latency_ms: latency,
        created_at: new Date().toISOString(),
      };

      if (latestDbCall && latestDbCall.consent_transcription) {
        latestDb.call_transcripts.push(segment);
      }
      trackUsage(latestDb, 'ai_translations', 1, 180);
      writeDb(latestDb);

      const segmentPayload = {
        type: 'transcript:segment',
        segment,
        audio: null,
      };
      broadcastToRoom(effectiveCall.room_code, segmentPayload);
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(segmentPayload));
      }
    };

    try {
      session = await connectLiveTranslateSession({
        sourceLanguage: sourceParam,
        targetLanguage: targetParam,
        onMessage: (message) => {
          if (closed) return;
          const content = message.serverContent;
          let partialChanged = false;

          if (content?.inputTranscription?.text) {
            if (!inputBuffer && !outputBuffer) turnStartMs = Date.now();
            inputBuffer = mergeChunk(inputBuffer, content.inputTranscription.text);
            partialChanged = true;
          }
          if (content?.outputTranscription?.text) {
            outputBuffer = mergeChunk(outputBuffer, content.outputTranscription.text);
            partialChanged = true;
          }

          if (partialChanged) {
            sendToSenderAndPeers({
              type: 'live:partial',
              speakerRole,
              speakerName,
              sourceLanguage: sourceParam,
              targetLanguage: targetParam,
              inputText: inputBuffer,
              outputText: outputBuffer,
            });
          }

          for (const part of content?.modelTurn?.parts ?? []) {
            if (part.inlineData?.data) {
              sendToSenderAndPeers({
                type: 'live:audio',
                audio: part.inlineData.data,
                speakerRole,
              });
            }
          }

          if (content?.interrupted) {
            sendToSenderAndPeers({
              type: 'live:interrupted',
              speakerRole,
            });
          }

          if (content?.turnComplete) {
            void flushCompletedTurn();
          }
        },
        onError: (err) => {
          console.warn('Gemini Live Translate session error:', getErrorMessage(err));
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(
              JSON.stringify({
                type: 'live:error',
                message: getErrorMessage(err),
              })
            );
          }
        },
        onClose: () => {
          void flushCompletedTurn();
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.close();
          }
        },
      });

      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify({ type: 'live:ready' }));
      }
    } catch (err) {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(
          JSON.stringify({
            type: 'live:error',
            message: getErrorMessage(err),
          })
        );
        clientWs.close();
      }
      return;
    }

    clientWs.on('message', (raw) => {
      if (closed || !session) return;
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; data?: string };
        if (msg.type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0) {
          session.sendRealtimeInput({
            audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' },
          });
        } else if (msg.type === 'stop') {
          void flushCompletedTurn();
        }
      } catch {
        // Ignore malformed socket frames
      }
    });

    clientWs.on('close', () => {
      closed = true;
      void flushCompletedTurn();
      try {
        session?.close();
      } catch {
        // ignore close errors
      }
    });
  });

  // --- Rate Limiting & Request Counting ---
  let usageFlushTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleUsageFlush = () => {
    if (usageFlushTimer) return;
    usageFlushTimer = setTimeout(() => {
      usageFlushTimer = null;
      try {
        writeDb(readDb());
      } catch {
        // ignore flush errors
      }
    }, 2000);
  };

  const onRateLimited = () => {
    try {
      const db = readDb();
      trackUsage(db, 'rate_limited_count', 1, 0);
      scheduleUsageFlush();
    } catch {
      // ignore tracking errors
    }
  };

  const generalLimiter = createRateLimiter({ tier: 'general', onRateLimited });
  const aiLimiter = createRateLimiter({ tier: 'ai', onRateLimited });

  app.use('/api', generalLimiter, (req, _res, next) => {
    if (req.path !== '/health' && req.method !== 'GET') {
      try {
        const db = readDb();
        trackUsage(db, 'total_requests', 1, 0);
        scheduleUsageFlush();
      } catch {
        // ignore
      }
    }
    next();
  });

  // --- REST API Routes ---

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      geminiConfigured: isGeminiConfigured(),
      livekitConfigured: Boolean(process.env.LIVEKIT_URL && process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET),
    });
  });

  app.get('/api/migration-seed', (_req, res) => {
    res.json(readDb());
  });

  app.get('/api/rtc/config', (req, res) => {
    const room = typeof req.query.room === 'string' ? req.query.room.trim().toUpperCase() : 'VV-ROOM';
    const identity = typeof req.query.clientId === 'string' ? req.query.clientId.slice(0, 64) : createId('rtc');
    const name = typeof req.query.name === 'string' ? req.query.name.slice(0, 64) : 'Participant';
    const livekitUrl = process.env.LIVEKIT_URL || '';
    const livekitToken = livekitUrl ? createLiveKitToken(room, identity, name) : null;

    res.json({
      mode: livekitToken ? 'livekit+webrtc' : 'webrtc-p2p',
      livekitUrl: livekitToken ? livekitUrl : null,
      livekitToken,
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
      ],
    });
  });

  app.get('/api/bootstrap', (req, res) => {
    const db = readDb();
    const { user, workspace, member } = getActiveContext(req, db);
    const wsId = workspace.id;

    const userWorkspaces = db.workspaces.filter((w) => w.owner_id === user.id);
    const contacts = db.contacts.filter((c) => !c.workspace_id || c.workspace_id === wsId);
    const projects = db.projects.filter((p) => !p.workspace_id || p.workspace_id === wsId);
    const projectIds = new Set(projects.map((p) => p.id));
    const attachedCallIds = new Set(
      db.project_call_links.filter((l) => projectIds.has(l.project_id)).map((l) => l.call_id)
    );
    const calls = db.calls.filter(
      (c) =>
        !c.workspace_id ||
        c.workspace_id === wsId ||
        c.participant_workspace_id === wsId ||
        c.participant_user_id === user.id ||
        attachedCallIds.has(c.id)
    );
    const callIds = new Set(calls.map((c) => c.id));
    const callById = new Map(calls.map((c) => [c.id, c]));
    const summaries = db.call_summaries.filter((s) => {
      if (!callIds.has(s.call_id)) return false;
      const call = callById.get(s.call_id);
      const isOwnerWs = !call?.workspace_id || call.workspace_id === wsId;
      return isOwnerWs || s.approval_status === 'Approved';
    });
    const records = db.business_records.filter((r) =>
      r.workspace_id ? r.workspace_id === wsId : callIds.has(r.call_id)
    );
    const action_items = db.action_items.filter(
      (a) => !a.workspace_id || a.workspace_id === wsId
    );
    const notifications = (db.notifications ?? []).filter(
      (n) => n.workspace_id === wsId || n.user_id === user.id
    );
    const project_call_links = db.project_call_links.filter(
      (l) => projectIds.has(l.project_id) || callIds.has(l.call_id)
    );
    const team_members = db.team_members.filter((m) => m.workspace_id === wsId);
    const templates = db.templates.filter((t) => t.workspace_id === wsId);
    const audit_logs = db.audit_logs.filter((a) => a.workspace_id === wsId).slice(0, 100);

    res.json({
      user,
      available_users: db.users.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        business_name: u.business_name,
        preferred_language: u.preferred_language,
        avatar_url: u.avatar_url,
      })),
      workspaces: userWorkspaces.length > 0 ? userWorkspaces : db.workspaces,
      active_workspace: workspace,
      team_members,
      active_member: member,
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
      usage_metrics: db.usage_metrics,
      rate_limit: getRateLimitSnapshot(getClientKey(req)),
    });
  });

  app.patch('/api/profile', (req, res) => {
    const db = readDb();
    const { user, workspace, member } = getActiveContext(req, db);
    const { name, email, phone, business_name, preferred_language, preferences } = req.body ?? {};
    if (typeof name === 'string' && name.trim()) user.name = name.trim();
    if (typeof email === 'string' && email.trim()) user.email = email.trim();
    if (typeof phone === 'string') user.phone = phone.trim();
    if (typeof business_name === 'string' && business_name.trim()) user.business_name = business_name.trim();
    if (isValidLanguage(preferred_language)) user.preferred_language = preferred_language;
    if (preferences && typeof preferences === 'object') {
      user.preferences = {
        preserve_numbers:
          typeof preferences.preserve_numbers === 'boolean'
            ? preferences.preserve_numbers
            : user.preferences?.preserve_numbers ?? true,
        auto_speak:
          typeof preferences.auto_speak === 'boolean'
            ? preferences.auto_speak
            : user.preferences?.auto_speak ?? true,
        default_consent:
          typeof preferences.default_consent === 'boolean'
            ? preferences.default_consent
            : user.preferences?.default_consent ?? true,
        approval_reminders:
          typeof preferences.approval_reminders === 'boolean'
            ? preferences.approval_reminders
            : user.preferences?.approval_reminders ?? true,
        theme:
          preferences.theme === 'dark' || preferences.theme === 'light'
            ? preferences.theme
            : user.preferences?.theme ?? 'light',
        push_notifications:
          typeof preferences.push_notifications === 'boolean'
            ? preferences.push_notifications
            : user.preferences?.push_notifications ?? false,
      };
    }
    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'profile.updated',
      resource_type: 'UserProfile',
      resource_id: user.id,
      details: `Updated profile or preferences (${user.name}, ${user.preferred_language}).`,
    });
    writeDb(db);
    res.json(user);
  });

  // --- Workspaces & RBAC Team ---
  app.post('/api/workspaces', (req, res) => {
    const db = readDb();
    const { user, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager'], res, 'create a workspace')) return;

    const { name, business_type, gst_number, address } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'Workspace name is required.' });
      return;
    }
    const now = new Date().toISOString();
    const ws: WorkspaceOrg = {
      id: createId('ws'),
      name: name.trim(),
      business_type: typeof business_type === 'string' && business_type.trim() ? business_type.trim() : 'Wholesale Trade',
      gst_number: typeof gst_number === 'string' ? gst_number.trim() : '',
      address: typeof address === 'string' ? address.trim() : '',
      currency: 'INR',
      owner_id: user.id,
      created_at: now,
    };
    db.workspaces.push(ws);

    const ownerMember: TeamMember = {
      id: createId('mem'),
      workspace_id: ws.id,
      name: user.name,
      email: user.email,
      phone: user.phone || '',
      role: 'Owner',
      preferred_language: user.preferred_language,
      status: 'Active',
      created_at: now,
    };
    db.team_members.push(ownerMember);

    const defaultTpl: DocumentTemplate = {
      id: createId('tpl'),
      workspace_id: ws.id,
      name: 'Standard GST Tax Invoice',
      doc_type: 'Invoice',
      company_header: ws.name,
      tax_id_gst: ws.gst_number,
      billing_address: ws.address,
      footer_notes: 'Thank you for your business.',
      terms_and_conditions: 'Payment due as agreed.',
      accent_color: '#0D9488',
      show_tax_column: true,
      tax_rate_percent: 5,
      is_default: true,
      created_at: now,
      updated_at: now,
    };
    db.templates.push(defaultTpl);

    appendAuditLog(db, {
      workspace_id: ws.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'workspace.created',
      resource_type: 'Workspace',
      resource_id: ws.id,
      details: `Created workspace "${ws.name}".`,
    });
    writeDb(db);
    res.status(201).json({ workspace: ws, ownerMember });
  });

  app.post('/api/team', (req, res) => {
    const db = readDb();
    const { workspace, member: actor } = getActiveContext(req, db);
    if (!requireRole(actor, ['Owner'], res, 'invite team members')) return;

    const { name, email, phone, role, preferred_language } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim() || typeof email !== 'string' || !email.trim()) {
      res.status(400).json({ error: 'Member name and email are required.' });
      return;
    }
    const validRole: UserRole = ALLOWED_ROLES.has(role) ? role : 'Operator';
    const validLang: SupportedLanguage = isValidLanguage(preferred_language) ? preferred_language : 'en';

    const newMember: TeamMember = {
      id: createId('mem'),
      workspace_id: workspace.id,
      name: name.trim(),
      email: email.trim(),
      phone: typeof phone === 'string' ? phone.trim() : '',
      role: validRole,
      preferred_language: validLang,
      status: 'Active',
      created_at: new Date().toISOString(),
    };
    db.team_members.push(newMember);
    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: actor.name,
      actor_role: actor.role,
      action: 'team.member_added',
      resource_type: 'TeamMember',
      resource_id: newMember.id,
      details: `Added ${newMember.name} (${newMember.role}) to ${workspace.name}.`,
    });
    writeDb(db);
    res.status(201).json(newMember);
  });

  app.patch('/api/team/:id', (req, res) => {
    const db = readDb();
    const { workspace, member: actor } = getActiveContext(req, db);
    if (!requireRole(actor, ['Owner'], res, 'modify team member roles')) return;

    const target = db.team_members.find((m) => m.id === req.params.id && m.workspace_id === workspace.id);
    if (!target) {
      res.status(404).json({ error: 'Team member not found.' });
      return;
    }
    const { role, status } = req.body ?? {};
    const prevRole = target.role;
    if (ALLOWED_ROLES.has(role)) target.role = role;
    if (status === 'Active' || status === 'Invited') target.status = status;

    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: actor.name,
      actor_role: actor.role,
      action: 'team.role_updated',
      resource_type: 'TeamMember',
      resource_id: target.id,
      details: `Changed ${target.name} role from ${prevRole} to ${target.role}.`,
    });
    writeDb(db);
    res.json(target);
  });

  app.delete('/api/team/:id', (req, res) => {
    const db = readDb();
    const { workspace, member: actor } = getActiveContext(req, db);
    if (!requireRole(actor, ['Owner'], res, 'remove team members')) return;

    const wsMembers = db.team_members.filter((m) => m.workspace_id === workspace.id);
    if (wsMembers.length <= 1) {
      res.status(400).json({ error: 'Cannot remove the last member of a workspace.' });
      return;
    }
    const idx = db.team_members.findIndex((m) => m.id === req.params.id && m.workspace_id === workspace.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Team member not found.' });
      return;
    }
    const [removed] = db.team_members.splice(idx, 1);
    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: actor.name,
      actor_role: actor.role,
      action: 'team.member_removed',
      resource_type: 'TeamMember',
      resource_id: removed.id,
      details: `Removed ${removed.name} (${removed.role}) from ${workspace.name}.`,
    });
    writeDb(db);
    res.json({ deleted: true });
  });

  // --- Document Templates (Invoice / PO / Quotation) ---
  app.get('/api/templates', (req, res) => {
    const db = readDb();
    const { workspace } = getActiveContext(req, db);
    res.json(db.templates.filter((t) => t.workspace_id === workspace.id));
  });

  app.post('/api/templates', (req, res) => {
    const db = readDb();
    const { workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager'], res, 'create invoice or PO templates')) return;

    const {
      name,
      doc_type,
      company_header,
      tax_id_gst,
      billing_address,
      footer_notes,
      terms_and_conditions,
      accent_color,
      show_tax_column,
      tax_rate_percent,
      is_default,
    } = req.body ?? {};

    if (typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'Template name is required.' });
      return;
    }
    const now = new Date().toISOString();
    const validType =
      doc_type === 'Purchase Order' || doc_type === 'Quotation' ? doc_type : 'Invoice';

    if (is_default) {
      for (const t of db.templates) {
        if (t.workspace_id === workspace.id) t.is_default = false;
      }
    }

    const tpl: DocumentTemplate = {
      id: createId('tpl'),
      workspace_id: workspace.id,
      name: name.trim(),
      doc_type: validType,
      company_header:
        typeof company_header === 'string' && company_header.trim()
          ? company_header.trim()
          : workspace.name,
      tax_id_gst: typeof tax_id_gst === 'string' ? tax_id_gst.trim() : workspace.gst_number,
      billing_address:
        typeof billing_address === 'string' ? billing_address.trim() : workspace.address,
      footer_notes: typeof footer_notes === 'string' ? footer_notes.trim() : '',
      terms_and_conditions:
        typeof terms_and_conditions === 'string' ? terms_and_conditions.trim() : '',
      accent_color: typeof accent_color === 'string' && accent_color ? accent_color : '#0D9488',
      show_tax_column: Boolean(show_tax_column),
      tax_rate_percent:
        typeof tax_rate_percent === 'number' && tax_rate_percent >= 0 && tax_rate_percent <= 40
          ? tax_rate_percent
          : 5,
      is_default: Boolean(is_default),
      created_at: now,
      updated_at: now,
    };

    db.templates.unshift(tpl);
    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'template.created',
      resource_type: 'DocumentTemplate',
      resource_id: tpl.id,
      details: `Created ${tpl.doc_type} template "${tpl.name}".`,
    });
    writeDb(db);
    res.status(201).json(tpl);
  });

  app.patch('/api/templates/:id', (req, res) => {
    const db = readDb();
    const { workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager'], res, 'edit templates')) return;

    const tpl = db.templates.find((t) => t.id === req.params.id && t.workspace_id === workspace.id);
    if (!tpl) {
      res.status(404).json({ error: 'Template not found.' });
      return;
    }

    const body = req.body ?? {};
    if (typeof body.name === 'string' && body.name.trim()) tpl.name = body.name.trim();
    if (body.doc_type === 'Invoice' || body.doc_type === 'Purchase Order' || body.doc_type === 'Quotation') {
      tpl.doc_type = body.doc_type;
    }
    if (typeof body.company_header === 'string') tpl.company_header = body.company_header.trim();
    if (typeof body.tax_id_gst === 'string') tpl.tax_id_gst = body.tax_id_gst.trim();
    if (typeof body.billing_address === 'string') tpl.billing_address = body.billing_address.trim();
    if (typeof body.footer_notes === 'string') tpl.footer_notes = body.footer_notes.trim();
    if (typeof body.terms_and_conditions === 'string') tpl.terms_and_conditions = body.terms_and_conditions.trim();
    if (typeof body.show_tax_column === 'boolean') tpl.show_tax_column = body.show_tax_column;
    if (typeof body.tax_rate_percent === 'number' && body.tax_rate_percent >= 0 && body.tax_rate_percent <= 40) {
      tpl.tax_rate_percent = body.tax_rate_percent;
    }
    if (body.is_default === true) {
      for (const t of db.templates) {
        if (t.workspace_id === workspace.id) t.is_default = false;
      }
      tpl.is_default = true;
    }
    tpl.updated_at = new Date().toISOString();

    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'template.updated',
      resource_type: 'DocumentTemplate',
      resource_id: tpl.id,
      details: `Updated template "${tpl.name}".`,
    });
    writeDb(db);
    res.json(tpl);
  });

  app.delete('/api/templates/:id', (req, res) => {
    const db = readDb();
    const { workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager'], res, 'delete templates')) return;

    const idx = db.templates.findIndex((t) => t.id === req.params.id && t.workspace_id === workspace.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Template not found.' });
      return;
    }
    const [removed] = db.templates.splice(idx, 1);
    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'template.deleted',
      resource_type: 'DocumentTemplate',
      resource_id: removed.id,
      details: `Deleted template "${removed.name}".`,
    });
    writeDb(db);
    res.json({ deleted: true });
  });

  // --- Contacts ---
  app.get('/api/contacts', (req, res) => {
    const db = readDb();
    const { workspace } = getActiveContext(req, db);
    res.json(db.contacts.filter((c) => !c.workspace_id || c.workspace_id === workspace.id));
  });

  app.post('/api/contacts', (req, res) => {
    const db = readDb();
    const { user, workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager', 'Operator'], res, 'create contacts')) return;

    const { name, phone_number, business_name, preferred_language, notes } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'Contact name is required.' });
      return;
    }
    if (typeof phone_number !== 'string' || !phone_number.trim()) {
      res.status(400).json({ error: 'Phone number is required.' });
      return;
    }
    const lang: SupportedLanguage = isValidLanguage(preferred_language) ? preferred_language : 'en';
    const matchedPlatformUser = db.users.find(
      (u) =>
        u.id !== user.id &&
        (u.name.toLowerCase() === name.trim().toLowerCase() ||
          (u.phone && u.phone.replace(/\s+/g, '') === phone_number.replace(/\s+/g, '')))
    );
    const contact = {
      id: createId('contact'),
      user_id: user.id,
      workspace_id: workspace.id,
      linked_user_id: matchedPlatformUser?.id ?? null,
      name: name.trim(),
      phone_number: phone_number.trim(),
      business_name: typeof business_name === 'string' ? business_name.trim() : '',
      preferred_language: lang,
      notes: typeof notes === 'string' ? notes.trim() : '',
      created_at: new Date().toISOString(),
    };
    db.contacts.unshift(contact);
    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'contact.created',
      resource_type: 'Contact',
      resource_id: contact.id,
      details: `Added contact ${contact.name} (${contact.phone_number}).`,
    });
    writeDb(db);
    res.status(201).json(contact);
  });

  app.patch('/api/contacts/:id', (req, res) => {
    const db = readDb();
    const { workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager', 'Operator'], res, 'edit contacts')) return;

    const contact = db.contacts.find((c) => c.id === req.params.id);
    if (!contact) {
      res.status(404).json({ error: 'Contact not found.' });
      return;
    }
    if (!canAccessWorkspaceRecord(contact.workspace_id, workspace.id)) {
      res.status(403).json({ error: 'You do not have permission to edit contacts in another workspace.' });
      return;
    }
    const { name, phone_number, business_name, preferred_language, notes } = req.body ?? {};
    if (typeof name === 'string' && name.trim()) contact.name = name.trim();
    if (typeof phone_number === 'string' && phone_number.trim()) contact.phone_number = phone_number.trim();
    if (typeof business_name === 'string') contact.business_name = business_name.trim();
    if (isValidLanguage(preferred_language)) contact.preferred_language = preferred_language;
    if (typeof notes === 'string') contact.notes = notes.trim();
    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'contact.updated',
      resource_type: 'Contact',
      resource_id: contact.id,
      details: `Updated contact ${contact.name}.`,
    });
    writeDb(db);
    res.json(contact);
  });

  app.delete('/api/contacts/:id', (req, res) => {
    const db = readDb();
    const { workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager'], res, 'delete contacts')) return;

    const idx = db.contacts.findIndex((c) => c.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Contact not found.' });
      return;
    }
    if (!canAccessWorkspaceRecord(db.contacts[idx].workspace_id, workspace.id)) {
      res.status(403).json({ error: 'You do not have permission to delete contacts in another workspace.' });
      return;
    }
    const [removed] = db.contacts.splice(idx, 1);
    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'contact.deleted',
      resource_type: 'Contact',
      resource_id: removed.id,
      details: `Deleted contact ${removed.name}.`,
    });
    writeDb(db);
    res.json({ deleted: true });
  });

  // --- Calls & Scheduling ---
  app.post('/api/calls', (req, res) => {
    const db = readDb();
    const { user, workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager', 'Operator'], res, 'start or schedule calls')) return;

    const {
      contact_id,
      contact_name,
      contact_phone,
      contact_business,
      source_language,
      target_language,
      auto_detect_language,
      consent_transcription,
      project_id,
      topic,
      scheduled_at,
      reminder_minutes,
    } = req.body ?? {};

    if (!isValidLanguage(source_language) || !isValidLanguage(target_language)) {
      res.status(400).json({ error: 'Valid source_language and target_language (en, ta, hi) are required.' });
      return;
    }

    const matchedContact = contact_id
      ? db.contacts.find((c) => c.id === contact_id && canAccessWorkspaceRecord(c.workspace_id, workspace.id))
      : null;
    if (contact_id && !matchedContact) {
      res.status(403).json({ error: 'Selected contact does not belong to the active workspace.' });
      return;
    }

    const validatedProjectId = typeof project_id === 'string' && project_id ? project_id : null;
    if (validatedProjectId) {
      const targetProject = db.projects.find((p) => p.id === validatedProjectId);
      if (!targetProject || !canAccessWorkspaceRecord(targetProject.workspace_id, workspace.id)) {
        res.status(403).json({ error: 'Selected project does not belong to the active workspace.' });
        return;
      }
    }

    const roomCode = `VV-${Math.floor(1000 + Math.random() * 9000)}`;
    const now = new Date().toISOString();
    const isScheduled = typeof scheduled_at === 'string' && scheduled_at.trim().length > 0;
    const parsedSchedule = isScheduled ? new Date(scheduled_at) : null;
    if (isScheduled && (!parsedSchedule || Number.isNaN(parsedSchedule.getTime()))) {
      res.status(400).json({ error: 'Invalid scheduled_at date/time.' });
      return;
    }

    const resolvedContactName =
      matchedContact?.name ||
      (typeof contact_name === 'string' && contact_name.trim()
        ? contact_name.trim()
        : 'External Participant');
    const resolvedContactPhone =
      matchedContact?.phone_number ||
      (typeof contact_phone === 'string' ? contact_phone.trim() : '');
    const participantUser = resolveParticipantUser(
      db,
      user.id,
      matchedContact?.id ?? null,
      resolvedContactName,
      resolvedContactPhone
    );
    const participantWs = participantUser
      ? db.workspaces.find((w) => w.owner_id === participantUser.id) ?? null
      : null;

    const call: CallSession = {
      id: createId('call'),
      caller_id: user.id,
      caller_name: user.name,
      workspace_id: workspace.id,
      participant_user_id: participantUser?.id ?? null,
      participant_workspace_id: participantWs?.id ?? null,
      contact_id: matchedContact ? matchedContact.id : null,
      contact_name: resolvedContactName,
      contact_phone: resolvedContactPhone,
      contact_business:
        matchedContact?.business_name || (typeof contact_business === 'string' ? contact_business.trim() : ''),
      room_code: roomCode,
      started_at: parsedSchedule ? parsedSchedule.toISOString() : now,
      ended_at: null,
      scheduled_at: parsedSchedule ? parsedSchedule.toISOString() : null,
      reminder_minutes:
        typeof reminder_minutes === 'number' && reminder_minutes >= 0 ? reminder_minutes : 15,
      duration_seconds: 0,
      call_status: parsedSchedule ? 'scheduled' : 'active',
      source_language,
      target_language,
      auto_detect_language: Boolean(auto_detect_language),
      consent_transcription: consent_transcription !== false,
      project_id: validatedProjectId,
      topic: typeof topic === 'string' && topic.trim() ? topic.trim() : undefined,
      recording_url: null,
      recording_duration_seconds: null,
      participant_recording_url: null,
      participant_recording_duration_seconds: null,
      created_at: now,
    };

    db.calls.unshift(call);
    if (call.project_id) {
      db.project_call_links.push({
        id: createId('link'),
        project_id: call.project_id,
        call_id: call.id,
        created_at: now,
      });
    }

    if (!parsedSchedule) {
      trackUsage(db, 'webrtc_calls', 1, 0);
    }

    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: parsedSchedule ? 'call.scheduled' : 'call.started',
      resource_type: 'CallSession',
      resource_id: call.id,
      details: parsedSchedule
        ? `Scheduled call with ${call.contact_name} for ${call.scheduled_at} (Room ${call.room_code}).`
        : `Started live call with ${call.contact_name} (Room ${call.room_code}).`,
    });

    writeDb(db);
    res.status(201).json(call);
  });

  app.post('/api/calls/:id/start-scheduled', (req, res) => {
    const db = readDb();
    const { user, workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager', 'Operator'], res, 'start scheduled calls')) return;

    const call = db.calls.find((c) => c.id === req.params.id);
    if (!call) {
      res.status(404).json({ error: 'Scheduled call not found.' });
      return;
    }
    if (!canAccessCall(db, call, user.id, workspace.id)) {
      res.status(403).json({ error: 'You do not have permission to start this call.' });
      return;
    }
    const now = new Date().toISOString();
    call.call_status = 'active';
    call.started_at = now;
    trackUsage(db, 'webrtc_calls', 1, 0);
    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'call.started_scheduled',
      resource_type: 'CallSession',
      resource_id: call.id,
      details: `Started scheduled call with ${call.contact_name} (Room ${call.room_code}).`,
    });
    writeDb(db);
    res.json(call);
  });

  app.patch('/api/calls/:id/reschedule', (req, res) => {
    const db = readDb();
    const { user, workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager', 'Operator'], res, 'reschedule calls')) return;

    const call = db.calls.find((c) => c.id === req.params.id);
    if (!call) {
      res.status(404).json({ error: 'Call not found.' });
      return;
    }
    if (!isCallOwnerOrCaller(call, user.id, workspace.id)) {
      res.status(403).json({ error: 'Only the call owner workspace can reschedule this call.' });
      return;
    }
    const { scheduled_at, reminder_minutes } = req.body ?? {};
    if (typeof scheduled_at === 'string' && scheduled_at.trim()) {
      const parsed = new Date(scheduled_at);
      if (Number.isNaN(parsed.getTime())) {
        res.status(400).json({ error: 'Invalid date/time.' });
        return;
      }
      call.scheduled_at = parsed.toISOString();
      call.started_at = parsed.toISOString();
    }
    if (typeof reminder_minutes === 'number' && reminder_minutes >= 0) {
      call.reminder_minutes = reminder_minutes;
    }
    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'call.rescheduled',
      resource_type: 'CallSession',
      resource_id: call.id,
      details: `Rescheduled call with ${call.contact_name} to ${call.scheduled_at}.`,
    });
    writeDb(db);
    res.json(call);
  });

  app.get('/api/calls/by-room/:roomCode', (req, res) => {
    const db = readDb();
    const { user, workspace } = getActiveContext(req, db);
    const code = req.params.roomCode.trim().toUpperCase();
    const call = db.calls.find((c) => c.room_code.toUpperCase() === code);
    if (!call) {
      res.status(404).json({ error: `No active or recorded call found for room ${code}.` });
      return;
    }
    if (user.id !== call.caller_id) {
      call.participant_user_id = user.id;
      call.participant_workspace_id = workspace.id;
      writeDb(db);
    }
    const transcripts = db.call_transcripts.filter((t) => t.call_id === call.id);
    res.json({ call, transcripts });
  });

  app.get('/api/calls/:id', (req, res) => {
    const db = readDb();
    const { user, workspace } = getActiveContext(req, db);
    const call = db.calls.find((c) => c.id === req.params.id);
    if (!call) {
      res.status(404).json({ error: 'Call not found.' });
      return;
    }
    if (!canAccessCall(db, call, user.id, workspace.id)) {
      res.status(403).json({ error: 'You do not have access to this call.' });
      return;
    }
    const contact = call.contact_id
      ? db.contacts.find((c) => c.id === call.contact_id && canAccessWorkspaceRecord(c.workspace_id, workspace.id)) ?? null
      : null;
    const project = call.project_id
      ? db.projects.find((p) => p.id === call.project_id && canAccessWorkspaceRecord(p.workspace_id, workspace.id)) ?? null
      : null;
    const transcripts = db.call_transcripts.filter((t) => t.call_id === call.id);
    const rawSummary = db.call_summaries.find((s) => s.call_id === call.id) ?? null;
    const isOwnerWs = !call.workspace_id || call.workspace_id === workspace.id;
    const summary =
      rawSummary && (isOwnerWs || rawSummary.approval_status === 'Approved') ? rawSummary : null;
    const records = db.business_records.filter(
      (r) => r.call_id === call.id && (!r.workspace_id || r.workspace_id === workspace.id)
    );
    const action_items = db.action_items.filter(
      (a) => a.call_id === call.id && (!a.workspace_id || a.workspace_id === workspace.id)
    );
    res.json({ call, contact, project, transcripts, summary, records, action_items });
  });

  // --- Call Recording Upload & Playback (supports both caller & second-party participant, and Firestore-backed calls) ---
  app.post('/api/calls/:id/recording', (req, res) => {
    const db = readDb();
    const { user, workspace, member } = getActiveContext(req, db);
    const call = db.calls.find((c) => c.id === req.params.id);
    const callId = sanitizeIdForFile(req.params.id);
    if (!callId) {
      res.status(400).json({ error: 'Invalid call id.' });
      return;
    }

    if (call && !canAccessCall(db, call, user.id, workspace.id)) {
      res.status(403).json({ error: 'You do not have access to save recordings for this call.' });
      return;
    }
    const { audio_base64, mime_type, duration_seconds, party: bodyParty } = req.body ?? {};
    if (typeof audio_base64 !== 'string' || audio_base64.length < 32) {
      res.status(400).json({ error: 'Valid audio_base64 recording payload is required.' });
      return;
    }

    const queryParty = typeof req.query.party === 'string' ? req.query.party : '';
    const requestedParty = bodyParty || queryParty;
    const party: 'caller' | 'participant' =
      requestedParty === 'participant'
        ? 'participant'
        : requestedParty === 'caller'
          ? 'caller'
          : call && user.id !== call.caller_id
            ? 'participant'
            : 'caller';

    if (call && party === 'caller' && !isCallOwnerOrCaller(call, user.id, workspace.id)) {
      res.status(403).json({ error: 'Only the caller workspace can overwrite the caller recording.' });
      return;
    }

    const mime = typeof mime_type === 'string' ? mime_type.split(';')[0].trim().toLowerCase() : 'audio/webm';
    const ext =
      mime === 'audio/mp4' || mime === 'audio/m4a'
        ? 'mp4'
        : mime === 'audio/ogg'
          ? 'ogg'
          : mime === 'audio/mpeg' || mime === 'audio/mp3'
            ? 'mp3'
            : mime === 'audio/wav' || mime === 'audio/x-wav'
              ? 'wav'
              : 'webm';
    const fileKey = party === 'participant' ? `${callId}-participant` : callId;
    const filePath = resolveRecordingPath(fileKey, ext);

    if (!fs.existsSync(RECORDINGS_DIR)) {
      fs.mkdirSync(RECORDINGS_DIR, { recursive: true });
    }
    const buf = Buffer.from(audio_base64, 'base64');
    if (buf.byteLength < 16) {
      res.status(400).json({ error: 'Decoded audio recording payload is empty or invalid.' });
      return;
    }
    if (buf.byteLength > 20 * 1024 * 1024) {
      res.status(413).json({ error: 'Recording exceeds 20MB limit.' });
      return;
    }
    fs.writeFileSync(filePath, buf);

    const savedDuration =
      typeof duration_seconds === 'number' && duration_seconds >= 0
        ? Math.round(duration_seconds)
        : call?.duration_seconds ?? 0;

    const callerUrl = `/api/calls/${callId}/recording`;
    const participantUrl = `/api/calls/${callId}/recording?party=participant`;

    if (call) {
      if (party === 'participant') {
        call.participant_recording_url = participantUrl;
        call.participant_recording_duration_seconds = savedDuration;
        if (user.id !== call.caller_id) {
          call.participant_user_id = user.id;
          call.participant_workspace_id = workspace.id;
        }
      } else {
        call.recording_url = callerUrl;
        call.recording_duration_seconds = savedDuration;
      }

      appendAuditLog(db, {
        workspace_id: workspace.id,
        actor_name: member.name,
        actor_role: member.role,
        action: 'call.recording_saved',
        resource_type: 'CallSession',
        resource_id: call.id,
        details: `Saved ${party} audio recording (${Math.round(buf.byteLength / 1024)} KB) for call with ${call.contact_name}.`,
      });
      writeDb(db);
    }

    res.json({
      party,
      recording_url: party === 'participant' ? participantUrl : callerUrl,
      recording_duration_seconds: savedDuration,
      bytes: buf.byteLength,
    });
  });

  app.get('/api/calls/:id/recording', (req, res) => {
    const safeCallId = sanitizeIdForFile(req.params.id);
    if (!safeCallId) {
      res.status(400).json({ error: 'Invalid call id.' });
      return;
    }

    const candidates: Array<{ ext: string; mime: string }> = [
      { ext: 'webm', mime: 'audio/webm' },
      { ext: 'mp4', mime: 'audio/mp4' },
      { ext: 'ogg', mime: 'audio/ogg' },
      { ext: 'mp3', mime: 'audio/mpeg' },
      { ext: 'wav', mime: 'audio/wav' },
    ];
    const keysToTry =
      req.query.party === 'participant'
        ? [`${safeCallId}-participant`, safeCallId]
        : [safeCallId, `${safeCallId}-participant`];

    let foundPath: string | null = null;
    let foundMime = 'audio/webm';
    for (const fileKey of keysToTry) {
      for (const c of candidates) {
        const p = resolveRecordingPath(fileKey, c.ext);
        if (fs.existsSync(p)) {
          foundPath = p;
          foundMime = c.mime;
          break;
        }
      }
      if (foundPath) break;
    }

    if (!foundPath) {
      res.status(404).json({ error: 'Recording file not found.' });
      return;
    }

    const stat = fs.statSync(foundPath);
    const total = stat.size;
    const range = req.headers.range;

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10) || 0;
      const end = parts[1] ? Math.min(total - 1, parseInt(parts[1], 10)) : total - 1;
      if (start >= total || start > end) {
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Content-Type': foundMime,
      });
      fs.createReadStream(foundPath, { start, end }).pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Length': total,
        'Content-Type': foundMime,
        'Accept-Ranges': 'bytes',
      });
      fs.createReadStream(foundPath).pipe(res);
    }
  });

  app.post('/api/calls/:id/end', (req, res) => {
    const db = readDb();
    const { user, workspace, member } = getActiveContext(req, db);
    const call = db.calls.find((c) => c.id === req.params.id);
    if (!call) {
      res.status(404).json({ error: 'Call not found.' });
      return;
    }
    if (!canAccessCall(db, call, user.id, workspace.id)) {
      res.status(403).json({ error: 'You do not have permission to end this call.' });
      return;
    }
    const duration =
      typeof req.body?.duration_seconds === 'number' && req.body.duration_seconds >= 0
        ? Math.round(req.body.duration_seconds)
        : Math.max(1, Math.round((Date.now() - new Date(call.started_at).getTime()) / 1000));

    call.call_status = 'completed';
    call.ended_at = new Date().toISOString();
    call.duration_seconds = duration;
    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'call.ended',
      resource_type: 'CallSession',
      resource_id: call.id,
      details: `Ended call with ${call.contact_name} (${duration}s).`,
    });
    writeDb(db);

    broadcastToRoom(call.room_code, { type: 'call:ended', payload: { call_id: call.id, duration_seconds: duration } });
    res.json(call);
  });

  // --- AI Routes (with dedicated AI rate limiter) ---
  app.post('/api/ai/detect-language', aiLimiter, async (req, res) => {
    try {
      const { text } = req.body ?? {};
      if (typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'Text is required for language detection.' });
        return;
      }
      const detected_language = await detectTextLanguage(text);
      const db = readDb();
      trackUsage(db, 'ai_translations', 1, 60);
      writeDb(db);
      res.json({ detected_language });
    } catch (err) {
      res.status(getErrorStatus(err)).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/translate/batch', aiLimiter, async (req, res) => {
    try {
      const db = readDb();
      const { workspace, member } = getActiveContext(req, db);
      const { items, source_language, target_language, business_context } = req.body ?? {};
      if (!Array.isArray(items) || items.length === 0) {
        res.status(400).json({ error: 'Provide at least one text line to translate.' });
        return;
      }
      if (!isValidLanguageOrAuto(source_language) || !isValidLanguage(target_language)) {
        res.status(400).json({ error: 'Valid source_language (en, ta, hi, auto) and target_language are required.' });
        return;
      }

      const normalizedItems = items
        .slice(0, 50)
        .map((item, idx) => ({
          id: typeof item?.id === 'string' && item.id ? item.id : `line-${idx + 1}`,
          text: typeof item?.text === 'string' ? item.text : String(item ?? ''),
        }))
        .filter((i) => i.text.trim().length > 0);

      const batch = await batchTranslateTexts({
        items: normalizedItems,
        sourceLanguage: source_language,
        targetLanguage: target_language,
        businessContext: typeof business_context === 'string' ? business_context : workspace.name,
      });

      trackUsage(db, 'batch_translations', 1, batch.results.length * 120);
      trackUsage(db, 'ai_translations', batch.results.length, 0);
      appendAuditLog(db, {
        workspace_id: workspace.id,
        actor_name: member.name,
        actor_role: member.role,
        action: 'translate.batch',
        resource_type: 'BatchTranslation',
        resource_id: createId('batch'),
        details: `Batch-translated ${batch.results.length} lines (${source_language} → ${target_language}).`,
      });
      writeDb(db);

      res.json(batch);
    } catch (err) {
      res.status(getErrorStatus(err)).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/ai/parse-call-intent', aiLimiter, async (req, res) => {
    try {
      const db = readDb();
      const { workspace } = getActiveContext(req, db);
      const { text, audio_base64, audio_mime_type, source_language, contacts: bodyContacts } = req.body ?? {};
      const lang: LanguageOrAuto = isValidLanguageOrAuto(source_language) ? source_language : 'auto';
      const wsContacts = Array.isArray(bodyContacts) && bodyContacts.length > 0
        ? bodyContacts
        : db.contacts.filter((c) => !c.workspace_id || c.workspace_id === workspace.id);
      const parsed = await parseVoiceCallIntent({
        text: typeof text === 'string' ? text : undefined,
        base64Audio: typeof audio_base64 === 'string' ? audio_base64 : undefined,
        mimeType: typeof audio_mime_type === 'string' ? audio_mime_type : undefined,
        sourceLanguage: lang,
        contacts: wsContacts,
      });
      trackUsage(db, 'stt_requests', 1, 200);
      writeDb(db);
      res.json(parsed);
    } catch (err) {
      res.status(getErrorStatus(err)).json({ error: getErrorMessage(err) });
    }
  });

  app.post('/api/ai/assistant', aiLimiter, async (req, res) => {
    try {
      const { message, history, reply_language, workspaceContext: clientCtx } = req.body ?? {};
      if (typeof message !== 'string' || !message.trim()) {
        res.status(400).json({ error: 'Please enter a message for the assistant.' });
        return;
      }

      const db = readDb();
      const { user, workspace } = getActiveContext(req, db);
      const wsId = workspace.id;
      const wsCalls = db.calls.filter((c) => !c.workspace_id || c.workspace_id === wsId);
      const wsCallIds = new Set(wsCalls.map((c) => c.id));
      const summaryByCall = new Map(
        db.call_summaries.filter((s) => wsCallIds.has(s.call_id)).map((s) => [s.call_id, s])
      );

      const contactsSummary =
        typeof clientCtx?.contactsSummary === 'string'
          ? clientCtx.contactsSummary
          : db.contacts
              .filter((c) => !c.workspace_id || c.workspace_id === wsId)
              .slice(0, 12)
              .map((c) => `${c.name} (${c.business_name || 'No business'}, ${c.preferred_language})`)
              .join('; ');

      const projectsSummary =
        typeof clientCtx?.projectsSummary === 'string'
          ? clientCtx.projectsSummary
          : db.projects
              .filter((p) => !p.workspace_id || p.workspace_id === wsId)
              .slice(0, 10)
              .map((p) => `${p.name} [${p.status}]`)
              .join('; ');

      const recentCallsSummary =
        typeof clientCtx?.recentCallsSummary === 'string'
          ? clientCtx.recentCallsSummary
          : wsCalls
              .slice(0, 8)
              .map((c) => {
                const sum = summaryByCall.get(c.id);
                const purpose = sum?.structured_summary?.main_purpose || c.topic || 'General call';
                return `${c.contact_name} (${c.call_status}, ${c.source_language}->${c.target_language}, ${purpose})`;
              })
              .join('; ');

      const recordsSummary =
        typeof clientCtx?.recordsSummary === 'string'
          ? clientCtx.recordsSummary
          : db.business_records
              .filter((r) => (r.workspace_id ? r.workspace_id === wsId : wsCallIds.has(r.call_id)))
              .slice(0, 12)
              .map(
                (r) =>
                  `${r.record_type}: ${r.product_name || r.title}${
                    r.quantity !== null ? ` (${r.quantity} ${r.unit})` : ''
                  }${r.total_amount !== null ? ` ₹${r.total_amount}` : ''} [${r.business_status} / ${
                    r.approval_status
                  }${r.fulfillment_status ? ` / ${r.fulfillment_status}` : ''}]`
              )
              .join('; ');

      const openActionsSummary =
        typeof clientCtx?.openActionsSummary === 'string'
          ? clientCtx.openActionsSummary
          : db.action_items
              .filter((a) => (!a.workspace_id || a.workspace_id === wsId) && a.status === 'Open')
              .slice(0, 10)
              .map((a) => `${a.title}${a.due_date ? ` (due ${a.due_date})` : ''}`)
              .join('; ');

      const validHistory = Array.isArray(history)
        ? history
            .filter(
              (item): item is { role: 'user' | 'assistant'; text: string } =>
                Boolean(item) &&
                (item.role === 'user' || item.role === 'assistant') &&
                typeof item.text === 'string' &&
                item.text.trim().length > 0
            )
            .slice(-10)
            .map((item) => ({ role: item.role, text: item.text.trim().slice(0, 1500) }))
        : [];

      const validReplyLang =
        reply_language === 'auto' || isValidLanguage(reply_language) ? reply_language : 'auto';

      const result = await answerBusinessAssistantQuery({
        message: message.trim().slice(0, 2000),
        history: validHistory,
        replyLanguage: validReplyLang,
        workspaceContext: {
          userName: typeof clientCtx?.userName === 'string' ? clientCtx.userName : user.name,
          businessName:
            typeof clientCtx?.businessName === 'string'
              ? clientCtx.businessName
              : workspace.name || user.business_name,
          preferredLanguage: isValidLanguage(clientCtx?.preferredLanguage)
            ? clientCtx.preferredLanguage
            : user.preferred_language,
          contactsSummary,
          projectsSummary,
          recentCallsSummary,
          recordsSummary,
          openActionsSummary,
        },
      });

      trackUsage(db, 'assistant_queries', 1, 450);
      writeDb(db);
      res.json(result);
    } catch (err) {
      res.status(getErrorStatus(err)).json({ error: getErrorMessage(err) });
    }
  });

  // Live speech/text turn: transcribe (with optional auto-detect) -> translate -> TTS -> persist (if local) -> broadcast via WS
  app.post('/api/calls/:id/turn', aiLimiter, async (req, res) => {
    try {
      const db = readDb();
      const { user, workspace } = getActiveContext(req, db);
      const {
        speaker_role,
        speaker_name,
        source_language,
        target_language,
        text,
        audio_base64,
        audio_mime_type,
        timestamp_seconds,
        synthesize_audio,
        call_context,
      } = req.body ?? {};

      const dbCall = db.calls.find((c) => c.id === req.params.id);
      if (dbCall && !canAccessCall(db, dbCall, user.id, workspace.id)) {
        res.status(403).json({ error: 'You do not have access to post turns to this call.' });
        return;
      }

      if (!isValidLanguageOrAuto(source_language) || !isValidLanguage(target_language)) {
        res.status(400).json({ error: 'Valid source_language (en, ta, hi, auto) and target_language are required.' });
        return;
      }

      const call: CallSession | null =
        dbCall ??
        (call_context && typeof call_context === 'object'
          ? {
              id: req.params.id,
              caller_id: 'firestore',
              workspace_id: workspace.id,
              contact_id: null,
              contact_name:
                typeof call_context.contact_name === 'string' && call_context.contact_name
                  ? call_context.contact_name
                  : 'Trade Partner',
              contact_phone: '',
              contact_business:
                typeof call_context.contact_business === 'string' ? call_context.contact_business : '',
              room_code:
                typeof call_context.room_code === 'string' && call_context.room_code
                  ? call_context.room_code
                  : '',
              started_at:
                typeof call_context.started_at === 'string' && call_context.started_at
                  ? call_context.started_at
                  : new Date().toISOString(),
              ended_at: null,
              duration_seconds: 0,
              call_status: 'active',
              source_language: isValidLanguage(call_context.source_language)
                ? call_context.source_language
                : source_language === 'auto'
                  ? 'en'
                  : source_language,
              target_language: isValidLanguage(call_context.target_language)
                ? call_context.target_language
                : target_language,
              consent_transcription:
                typeof call_context.consent_transcription === 'boolean'
                  ? call_context.consent_transcription
                  : true,
              project_id: null,
              created_at: new Date().toISOString(),
            }
          : null);

      if (!call) {
        res.status(404).json({ error: 'Call not found.' });
        return;
      }

      let transcriptText = typeof text === 'string' ? text.trim() : '';
      let sttLatency = 0;
      let detectedLanguage: SupportedLanguage | undefined;

      if (!transcriptText && typeof audio_base64 === 'string' && audio_base64.length > 0) {
        const stt = await transcribeBusinessAudio({
          base64Audio: audio_base64,
          mimeType: typeof audio_mime_type === 'string' ? audio_mime_type : 'audio/webm',
          sourceLanguage: source_language,
        });
        transcriptText = stt.transcript;
        sttLatency = stt.latencyMs;
        detectedLanguage = stt.detectedLanguage;
        trackUsage(db, 'stt_requests', 1, 160);
      }

      if (!transcriptText) {
        if (typeof audio_base64 === 'string' && audio_base64.length > 0) {
          res.json({ skipped: true });
          return;
        }
        res.status(400).json({ error: 'No speech or text detected in turn.' });
        return;
      }

      const isAutoSource = source_language === 'auto';
      const resolvedSource: LanguageOrAuto =
        isAutoSource && detectedLanguage ? detectedLanguage : source_language;

      // Smart target adjustment ONLY when auto-detect is explicitly enabled
      let effectiveTarget: SupportedLanguage = target_language;
      if (isAutoSource) {
        const detected = detectedLanguage ?? (await detectTextLanguage(transcriptText));
        detectedLanguage = detected;
        if (detected === call.target_language && call.source_language !== call.target_language) {
          effectiveTarget = call.source_language;
        } else if (detected === call.source_language) {
          effectiveTarget = call.target_language;
        }
      }

      const preserveNums =
        typeof call_context?.preserve_numbers === 'boolean'
          ? call_context.preserve_numbers
          : user?.preferences?.preserve_numbers ?? true;

      const translation = await translateBusinessUtterance({
        text: transcriptText,
        sourceLanguage: resolvedSource,
        targetLanguage: effectiveTarget,
        businessContext: `${call.contact_business || 'Trade conversation'} (${call.contact_name})`,
        preserveNumbers: preserveNums,
      });

      trackUsage(db, 'ai_translations', 1, 180);

      let audioData: { base64Wav: string; mimeType: string } | null = null;
      if (synthesize_audio !== false) {
        try {
          audioData = await synthesizeTranslatedSpeech({
            text: translation.translatedText,
            language: effectiveTarget,
          });
          if (audioData) trackUsage(db, 'tts_requests', 1, 120);
        } catch (ttsErr) {
          console.warn('TTS synthesis fallback (continuing with transcript):', getErrorMessage(ttsErr));
        }
      }

      const finalSourceLanguage: SupportedLanguage = isAutoSource
        ? (detectedLanguage ?? translation.detectedLanguage)
        : source_language;

      const fallbackUserName =
        typeof call_context?.user_name === 'string' && call_context.user_name.trim()
          ? call_context.user_name.trim()
          : user.name;

      const segment: CallTranscriptSegment = {
        id: createId('tr'),
        call_id: call.id,
        speaker_role: speaker_role === 'participant' ? 'participant' : 'caller',
        speaker_name:
          typeof speaker_name === 'string' && speaker_name.trim()
            ? speaker_name.trim()
            : speaker_role === 'participant'
              ? call.contact_name
              : fallbackUserName,
        source_language: finalSourceLanguage,
        target_language: effectiveTarget,
        detected_language: isAutoSource ? (detectedLanguage ?? translation.detectedLanguage) : undefined,
        transcript_text: transcriptText,
        translated_text: translation.translatedText,
        timestamp_seconds:
          typeof timestamp_seconds === 'number'
            ? Math.max(0, Math.round(timestamp_seconds))
            : Math.max(0, Math.round((Date.now() - new Date(call.started_at).getTime()) / 1000)),
        latency_ms: sttLatency + translation.latencyMs,
        created_at: new Date().toISOString(),
      };

      if (dbCall && dbCall.consent_transcription) {
        const latestDb = readDb();
        latestDb.call_transcripts.push(segment);
        latestDb.usage_metrics = db.usage_metrics;
        writeDb(latestDb);
      } else {
        writeDb(db);
      }

      if (call.room_code) {
        broadcastToRoom(call.room_code, {
          type: 'transcript:segment',
          segment,
          audio: audioData,
        });
      }

      res.status(201).json({ segment, audio: audioData });
    } catch (err) {
      res.status(getErrorStatus(err)).json({ error: getErrorMessage(err) });
    }
  });

  // Post-call AI Business Intelligence generation (supports Firestore calls & transcripts)
  app.post('/api/calls/:id/summarize', aiLimiter, async (req, res) => {
    try {
      const db = readDb();
      const { user, workspace, member } = getActiveContext(req, db);
      const { call_context, transcripts: bodyTranscripts, caller_name: bodyCallerName } = req.body ?? {};

      const dbCall = db.calls.find((c) => c.id === req.params.id);
      if (dbCall && !canAccessCall(db, dbCall, user.id, workspace.id)) {
        res.status(403).json({ error: 'You do not have access to summarize this call.' });
        return;
      }

      const call: CallSession | null =
        dbCall ??
        (call_context && typeof call_context === 'object'
          ? {
              id: req.params.id,
              caller_id: 'firestore',
              workspace_id: workspace.id,
              contact_id: null,
              contact_name:
                typeof call_context.contact_name === 'string' && call_context.contact_name
                  ? call_context.contact_name
                  : 'Trade Partner',
              contact_phone: '',
              contact_business:
                typeof call_context.contact_business === 'string' ? call_context.contact_business : '',
              room_code:
                typeof call_context.room_code === 'string' ? call_context.room_code : 'VV-ROOM',
              started_at:
                typeof call_context.started_at === 'string'
                  ? call_context.started_at
                  : new Date().toISOString(),
              ended_at: null,
              duration_seconds:
                typeof call_context.duration_seconds === 'number' ? call_context.duration_seconds : 0,
              call_status: 'completed',
              source_language: isValidLanguage(call_context.source_language)
                ? call_context.source_language
                : 'en',
              target_language: isValidLanguage(call_context.target_language)
                ? call_context.target_language
                : 'en',
              consent_transcription: true,
              project_id: typeof call_context.project_id === 'string' ? call_context.project_id : null,
              created_at: new Date().toISOString(),
            }
          : null);

      if (!call) {
        res.status(404).json({ error: 'Call not found.' });
        return;
      }

      const existingSummary = dbCall ? db.call_summaries.find((s) => s.call_id === call.id) : undefined;
      if (existingSummary?.approval_status === 'Approved') {
        res.status(403).json({ error: 'This order is already confirmed and locked.' });
        return;
      }

      const transcripts: CallTranscriptSegment[] =
        Array.isArray(bodyTranscripts) && bodyTranscripts.length > 0
          ? bodyTranscripts
          : db.call_transcripts.filter((t) => t.call_id === call.id);

      if (transcripts.length === 0) {
        res.status(400).json({ error: 'Cannot summarize a call with no recorded transcript segments.' });
        return;
      }

      const callerDisplayName =
        typeof bodyCallerName === 'string' && bodyCallerName.trim()
          ? bodyCallerName.trim()
          : user.name;

      const extraction = await generateCallBusinessIntelligence({
        call,
        transcripts,
        callerName: callerDisplayName,
      });

      const now = new Date().toISOString();
      const existingSummaryIdx = dbCall
        ? db.call_summaries.findIndex((s) => s.call_id === call.id)
        : -1;

      const summary: CallSummary = {
        id: existingSummaryIdx >= 0 ? db.call_summaries[existingSummaryIdx].id : createId('sum'),
        call_id: call.id,
        summary_text: extraction.summary_text,
        structured_summary: extraction.structured_summary,
        approval_status: 'AI Draft',
        approved_by: null,
        approved_at: null,
        revision_history: [
          ...(existingSummaryIdx >= 0 ? db.call_summaries[existingSummaryIdx].revision_history : []),
          {
            timestamp: now,
            actor: 'VyaparVoice AI',
            from_status: existingSummaryIdx >= 0 ? db.call_summaries[existingSummaryIdx].approval_status : null,
            to_status: 'AI Draft',
            note: 'Generated structured business summary and draft records from transcript.',
          },
        ],
        created_at: existingSummaryIdx >= 0 ? db.call_summaries[existingSummaryIdx].created_at : now,
        updated_at: now,
      };

      const newRecords: BusinessRecord[] = (extraction.extracted_records ?? []).map((rec) => ({
        id: createId('rec'),
        user_id: user.id,
        workspace_id: call.workspace_id || workspace.id,
        call_id: call.id,
        project_id: call.project_id,
        record_type: rec.record_type || 'Inquiry',
        title: rec.title || rec.product_name || 'Business Discussion',
        product_name: rec.product_name || '',
        product_specifications: rec.product_specifications || '',
        quantity: typeof rec.quantity === 'number' ? rec.quantity : null,
        unit: rec.unit || '',
        unit_price: typeof rec.unit_price === 'number' ? rec.unit_price : null,
        currency: rec.currency || 'INR',
        total_amount: typeof rec.total_amount === 'number' ? rec.total_amount : null,
        delivery_date: rec.delivery_date || '',
        payment_terms: rec.payment_terms || '',
        business_status: rec.business_status || 'Discussed',
        approval_status: 'AI Draft',
        uncertainty_notes: rec.uncertainty_notes || '',
        created_at: now,
        updated_at: now,
      }));

      const newActions = (extraction.action_items ?? []).map((act) => ({
        id: createId('act'),
        call_id: call.id,
        project_id: call.project_id,
        workspace_id: call.workspace_id || workspace.id,
        title: act.title,
        description: act.description,
        assigned_to: act.assigned_to || callerDisplayName,
        due_date: act.due_date || '',
        status: 'Open' as const,
        created_at: now,
      }));

      if (dbCall) {
        if (existingSummaryIdx >= 0) {
          db.call_summaries[existingSummaryIdx] = summary;
        } else {
          db.call_summaries.unshift(summary);
        }
        db.business_records = db.business_records.filter(
          (r) => !(r.call_id === call.id && r.approval_status === 'AI Draft')
        );
        db.business_records.unshift(...newRecords);
        db.action_items = db.action_items.filter((a) => a.call_id !== call.id);
        db.action_items.unshift(...newActions);
        appendAuditLog(db, {
          workspace_id: workspace.id,
          actor_name: member.name,
          actor_role: member.role,
          action: 'summary.generated',
          resource_type: 'CallSummary',
          resource_id: summary.id,
          details: `Generated AI summary and ${newRecords.length} draft record(s) for call with ${call.contact_name}.`,
        });
      }

      trackUsage(db, 'ai_summaries', 1, 700);
      writeDb(db);
      res.json({ summary, records: newRecords, action_items: newActions });
    } catch (err) {
      res.status(getErrorStatus(err)).json({ error: getErrorMessage(err) });
    }
  });

  // Review, Edit, and Approve Summary (with Lock + Cross-User Project Routing)
  app.patch('/api/summaries/:id', (req, res) => {
    const db = readDb();
    const { user, workspace, member } = getActiveContext(req, db);
    const { summary_text, structured_summary, action, note } = req.body ?? {};

    if (action === 'approve') {
      if (!requireRole(member, ['Owner', 'Manager'], res, 'approve final business summaries')) return;
    } else {
      if (!requireRole(member, ['Owner', 'Manager', 'Operator'], res, 'edit summaries')) return;
    }

    const summary = db.call_summaries.find((s) => s.id === req.params.id);
    if (!summary) {
      res.status(404).json({ error: 'Summary not found.' });
      return;
    }
    const parentCall = db.calls.find((c) => c.id === summary.call_id);
    if (parentCall && !isCallOwnerOrCaller(parentCall, user.id, workspace.id)) {
      res.status(403).json({ error: 'Only the call owner workspace can review or approve this summary.' });
      return;
    }

    const prevStatus = summary.approval_status;
    if (prevStatus === 'Approved') {
      if (action === 'approve') {
        res.json(summary);
        return;
      }
      res.status(403).json({ error: 'This order is already confirmed and locked.' });
      return;
    }

    const now = new Date().toISOString();

    if (typeof summary_text === 'string') {
      summary.summary_text = summary_text;
    }
    if (structured_summary && typeof structured_summary === 'object') {
      summary.structured_summary = structured_summary;
    }

    let nextStatus: ApprovalStatus = prevStatus;
    if (action === 'approve') {
      nextStatus = 'Approved';
      summary.approved_by = member.name;
      summary.approved_at = now;
    } else if (action === 'mark_review') {
      nextStatus = 'Under Review';
    } else {
      nextStatus = 'Under Review';
    }

    summary.approval_status = nextStatus;
    summary.updated_at = now;
    summary.revision_history.push({
      timestamp: now,
      actor: member.name,
      from_status: prevStatus,
      to_status: nextStatus,
      note:
        typeof note === 'string' && note.trim()
          ? note.trim()
          : action === 'approve'
            ? `Reviewed and approved by ${member.name} (${member.role}).`
            : `Edited during review by ${member.name}.`,
    });

    if (action === 'approve') {
      const call = db.calls.find((c) => c.id === summary.call_id) ?? null;
      const callRecords = db.business_records.filter((r) => r.call_id === summary.call_id);
      const groupId = callRecords[0]?.fulfillment_group_id || createId('ordgrp');

      const contact = call?.contact_id
        ? db.contacts.find((c) => c.id === call.contact_id) ?? null
        : null;

      const sellerUser =
        (contact?.linked_user_id
          ? db.users.find((u) => u.id === contact.linked_user_id)
          : null) ??
        db.users.find(
          (u) =>
            u.id !== user.id &&
            ((call?.contact_name && u.name.toLowerCase() === call.contact_name.toLowerCase()) ||
              (call?.contact_phone &&
                u.phone &&
                u.phone.replace(/\s+/g, '') === call.contact_phone.replace(/\s+/g, '')))
        ) ??
        null;

      const sellerDisplayName = sellerUser?.name || call?.contact_name || 'Seller';
      const sellerWs = sellerUser
        ? db.workspaces.find((w) => w.owner_id === sellerUser.id) ?? db.workspaces[0]
        : null;

      if (call) {
        call.caller_name = call.caller_name || user.name;
        if (sellerUser) {
          call.participant_user_id = sellerUser.id;
          call.participant_workspace_id = sellerWs?.id ?? null;
        }
      }

      for (const rec of callRecords) {
        rec.approval_status = 'Approved';
        if (rec.business_status !== 'Delivered' && rec.business_status !== 'Cancelled') {
          rec.business_status = 'Ordered';
        }
        rec.fulfillment_group_id = groupId;
        rec.fulfillment_status = rec.fulfillment_status || 'awaiting_delivery';
        rec.buyer_user_id = user.id;
        rec.buyer_name = user.name;
        rec.seller_user_id = sellerUser?.id;
        rec.seller_name = sellerDisplayName;
        rec.updated_at = now;
      }

      if (callRecords.length > 0) {
        if (!Array.isArray(db.notifications)) {
          db.notifications = [];
        }
        const totalQty = callRecords.reduce((acc, r) => acc + (r.quantity ?? 0), 0);
        const primaryUnit = callRecords[0]?.unit || 'units';
        const itemsSummary = callRecords
          .map((r) =>
            `${r.product_name || r.title}${
              r.quantity !== null ? ` (${r.quantity}${r.unit ? ` ${r.unit}` : ''})` : ''
            }`
          )
          .join(', ');
        const grandTotal = callRecords.reduce((acc, r) => acc + (r.total_amount ?? 0), 0);
        const deliveryDate = callRecords[0]?.delivery_date || 'stipulated time';

        // Buyer notification: awaiting delivery
        if (
          !db.notifications.some(
            (n) => n.fulfillment_group_id === groupId && n.type === 'order_awaiting_receipt'
          )
        ) {
          db.notifications.unshift({
            id: createId('notif'),
            user_id: user.id,
            workspace_id: call?.workspace_id || workspace.id,
            type: 'order_awaiting_receipt',
            title: `Order Placed with ${sellerDisplayName}`,
            message: `${itemsSummary}${totalQty > 0 ? ` · Total Qty: ${totalQty} ${primaryUnit}` : ''}${
              grandTotal > 0 ? ` · ₹${grandTotal.toLocaleString('en-IN')}` : ''
            }. Receive order by ${deliveryDate}.`,
            fulfillment_group_id: groupId,
            project_id: call?.project_id ?? null,
            call_id: summary.call_id,
            read: false,
            created_at: now,
          });
        }

        // Route order directly into Seller's Project folder + send Seller reminder notification
        if (sellerUser) {
          const sellerWs = db.workspaces.find((w) => w.owner_id === sellerUser.id) ?? db.workspaces[0];
          const firstBuyerName = user.name.split(' ')[0].toLowerCase();
          let sellerProject: Project | undefined =
            db.projects.find(
              (p) =>
                p.workspace_id === sellerWs.id &&
                p.status === 'Active' &&
                (p.name.toLowerCase().includes(user.name.toLowerCase()) ||
                  p.name.toLowerCase().includes(firstBuyerName) ||
                  p.name.toLowerCase().includes('incoming orders'))
            ) ?? db.projects.find((p) => p.workspace_id === sellerWs.id && p.status === 'Active');

          if (!sellerProject) {
            sellerProject = {
              id: createId('proj'),
              user_id: sellerUser.id,
              workspace_id: sellerWs.id,
              name: `Orders from ${user.name}`,
              description: `Approved customer orders received from ${user.name} (${user.business_name}).`,
              status: 'Active',
              notes: `Deliver products within stipulated timeline and mark Finished once dispatched.`,
              created_at: now,
              updated_at: now,
            };
            db.projects.unshift(sellerProject);
          } else {
            sellerProject.updated_at = now;
          }

          const mirroredCallId = `order-${groupId}`;
          const alreadyMirrored = db.business_records.some(
            (r) => r.workspace_id === sellerWs.id && r.fulfillment_group_id === groupId
          );
          if (!alreadyMirrored) {
            const mirroredRecords: BusinessRecord[] = callRecords.map((rec) => ({
              ...rec,
              id: createId('rec'),
              user_id: sellerUser.id,
              workspace_id: sellerWs.id,
              call_id: mirroredCallId,
              project_id: sellerProject.id,
              approval_status: 'Approved',
              business_status: 'Ordered',
              fulfillment_group_id: groupId,
              fulfillment_status: 'awaiting_delivery',
              buyer_user_id: user.id,
              buyer_name: user.name,
              seller_user_id: sellerUser.id,
              seller_name: sellerUser.name,
              created_at: now,
              updated_at: now,
            }));
            db.business_records.unshift(...mirroredRecords);

            db.action_items.unshift({
              id: createId('act'),
              call_id: mirroredCallId,
              project_id: sellerProject.id,
              workspace_id: sellerWs.id,
              title: `Deliver order to ${user.name}: ${itemsSummary}`,
              description: `${callRecords.length} item(s)${
                totalQty > 0 ? ` · Total Qty: ${totalQty}` : ''
              }${grandTotal > 0 ? ` · ₹${grandTotal.toLocaleString('en-IN')}` : ''} · Deliver by ${deliveryDate}.`,
              assigned_to: sellerUser.name,
              due_date: callRecords[0]?.delivery_date || '',
              status: 'Open',
              created_at: now,
            });

            db.notifications.unshift({
              id: createId('notif'),
              user_id: sellerUser.id,
              workspace_id: sellerWs.id,
              type: 'order_to_deliver',
              title: `New Order to Deliver — ${user.name}`,
              message: `${itemsSummary}${
                totalQty > 0 ? ` (Total Qty: ${totalQty})` : ''
              } · Deliver by ${deliveryDate}. Open "${sellerProject.name}" to mark Finished.`,
              fulfillment_group_id: groupId,
              project_id: sellerProject.id,
              call_id: null,
              read: false,
              created_at: now,
            });

            appendAuditLog(db, {
              workspace_id: sellerWs.id,
              actor_name: user.name,
              actor_role: 'Owner',
              action: 'order.received_in_project',
              resource_type: 'Project',
              resource_id: sellerProject.id,
              details: `Received approved order from ${user.name}: ${itemsSummary} (Group ${groupId}).`,
            });
          }
        }
      }
    }

    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: action === 'approve' ? 'summary.approved' : 'summary.updated',
      resource_type: 'CallSummary',
      resource_id: summary.id,
      details: `${action === 'approve' ? 'Approved' : 'Updated'} summary (${prevStatus} → ${nextStatus}).`,
    });

    writeDb(db);
    res.json(summary);
  });

  // Update or Approve Individual Business Record (locked after approval)
  app.patch('/api/records/:id', (req, res) => {
    const db = readDb();
    const { workspace, member } = getActiveContext(req, db);
    const body = req.body ?? {};

    if (body.action === 'approve') {
      if (!requireRole(member, ['Owner', 'Manager'], res, 'approve business records')) return;
    } else {
      if (!requireRole(member, ['Owner', 'Manager', 'Operator'], res, 'edit business records')) return;
    }

    const record = db.business_records.find((r) => r.id === req.params.id);
    if (!record) {
      res.status(404).json({ error: 'Business record not found.' });
      return;
    }
    if (!canAccessWorkspaceRecord(record.workspace_id, workspace.id)) {
      res.status(403).json({ error: 'You do not have permission to edit records in another workspace.' });
      return;
    }
    if (typeof body.project_id === 'string' && body.project_id) {
      const targetProj = db.projects.find((p) => p.id === body.project_id);
      if (!targetProj || !canAccessWorkspaceRecord(targetProj.workspace_id, workspace.id)) {
        res.status(403).json({ error: 'Target project does not belong to the active workspace.' });
        return;
      }
    }
    if (record.approval_status === 'Approved') {
      if (body.action === 'approve') {
        res.json(record);
        return;
      }
      res.status(403).json({ error: 'This order item is already confirmed and locked.' });
      return;
    }

    const now = new Date().toISOString();
    const prevApproval = record.approval_status;

    const stringFields = [
      'title',
      'product_name',
      'product_specifications',
      'unit',
      'currency',
      'delivery_date',
      'payment_terms',
      'uncertainty_notes',
    ] as const;

    for (const field of stringFields) {
      if (typeof body[field] === 'string') {
        record[field] = body[field].trim();
      }
    }

    if (body.quantity === null || typeof body.quantity === 'number') {
      record.quantity = body.quantity;
    }
    if (body.unit_price === null || typeof body.unit_price === 'number') {
      record.unit_price = body.unit_price;
    }
    if (body.total_amount === null || typeof body.total_amount === 'number') {
      record.total_amount = body.total_amount;
    } else if (typeof record.quantity === 'number' && typeof record.unit_price === 'number') {
      record.total_amount = Math.round(record.quantity * record.unit_price * 100) / 100;
    }

    if (typeof body.business_status === 'string') {
      record.business_status = body.business_status as BusinessStatus;
    }
    if (typeof body.record_type === 'string') {
      record.record_type = body.record_type as BusinessRecord['record_type'];
    }
    if (body.project_id === null || typeof body.project_id === 'string') {
      record.project_id = body.project_id || null;
      if (record.project_id) {
        const exists = db.project_call_links.some(
          (l) => l.project_id === record.project_id && l.call_id === record.call_id
        );
        if (!exists) {
          db.project_call_links.push({
            id: createId('link'),
            project_id: record.project_id,
            call_id: record.call_id,
            created_at: now,
          });
        }
      }
    }

    if (body.action === 'approve') {
      record.approval_status = 'Approved';
    } else if (prevApproval === 'Edited After Approval') {
      record.approval_status = 'Edited After Approval';
    } else {
      record.approval_status = 'Under Review';
    }

    record.updated_at = now;
    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: body.action === 'approve' ? 'record.approved' : 'record.updated',
      resource_type: 'BusinessRecord',
      resource_id: record.id,
      details: `${body.action === 'approve' ? 'Approved' : 'Updated'} record "${record.product_name || record.title}".`,
    });
    writeDb(db);
    res.json(record);
  });

  // Seller Manual Item Cost Entry, Total Calculation, Auto-Generated Bill & Reference/PNR Tracking
  function applySellerOrderPricing(
    db: DatabaseSchema,
    groupId: string,
    workspaceId: string,
    itemsInput: unknown,
    referenceNumberInput: unknown,
    now: string
  ): {
    sellerRecords: BusinessRecord[];
    grandTotal: number;
    referenceNumber: string;
    billGeneratedAt: string;
  } {
    const allGroupRecords = db.business_records.filter((r) => r.fulfillment_group_id === groupId);
    const sellerRecords = allGroupRecords.filter((r) => r.workspace_id === workspaceId);
    const targetRecords = sellerRecords.length > 0 ? sellerRecords : allGroupRecords;
    const otherRecords = allGroupRecords.filter((r) => r.workspace_id !== workspaceId);

    const parsedItems = Array.isArray(itemsInput)
      ? (itemsInput as Array<{
          id?: unknown;
          unit_price?: unknown;
          total_amount?: unknown;
        }>)
      : [];

    const matchedCounterpartIds = new Set<string>();
    if (parsedItems.length > 0) {
      targetRecords.forEach((rec, idx) => {
        const patch = parsedItems.find((p) => p && p.id === rec.id) ?? parsedItems[idx];
        if (!patch) return;

        const hasTotal =
          typeof patch.total_amount === 'number' &&
          Number.isFinite(patch.total_amount) &&
          patch.total_amount >= 0;
        const hasUnitPrice =
          typeof patch.unit_price === 'number' &&
          Number.isFinite(patch.unit_price) &&
          patch.unit_price >= 0;

        if (hasTotal) {
          rec.total_amount = roundMoney(patch.total_amount as number);
          if (hasUnitPrice) {
            rec.unit_price = roundMoney(patch.unit_price as number);
          } else if (typeof rec.quantity === 'number' && rec.quantity > 0) {
            rec.unit_price = roundMoney(rec.total_amount / rec.quantity);
          }
        } else if (hasUnitPrice) {
          rec.unit_price = roundMoney(patch.unit_price as number);
          if (typeof rec.quantity === 'number' && rec.quantity >= 0) {
            rec.total_amount = roundMoney(rec.quantity * rec.unit_price);
          }
        } else if (patch.total_amount === null && patch.unit_price === null) {
          rec.unit_price = null;
          rec.total_amount = null;
        }
        rec.seller_priced_at = now;
        rec.bill_generated_at = now;
        rec.updated_at = now;

        // Sync matching item into Buyer's workspace record for the same order group
        const counterpart =
          otherRecords.find(
            (o) =>
              !matchedCounterpartIds.has(o.id) &&
              o.product_name === rec.product_name &&
              o.quantity === rec.quantity &&
              o.unit === rec.unit
          ) ??
          (otherRecords[idx] && !matchedCounterpartIds.has(otherRecords[idx].id)
            ? otherRecords[idx]
            : undefined);
        if (counterpart) {
          matchedCounterpartIds.add(counterpart.id);
          counterpart.unit_price = rec.unit_price;
          counterpart.total_amount = rec.total_amount;
          counterpart.seller_priced_at = now;
          counterpart.bill_generated_at = now;
          counterpart.updated_at = now;
        }
      });
    } else {
      for (const rec of allGroupRecords) {
        rec.bill_generated_at = rec.bill_generated_at || now;
        rec.updated_at = now;
      }
    }

    const refStr =
      typeof referenceNumberInput === 'string'
        ? referenceNumberInput.trim()
        : targetRecords[0]?.reference_number || '';
    if (typeof referenceNumberInput === 'string') {
      for (const rec of allGroupRecords) {
        rec.reference_number = refStr;
        rec.updated_at = now;
      }
    }

    const grandTotal = roundMoney(
      targetRecords.reduce((sum, r) => sum + (typeof r.total_amount === 'number' ? r.total_amount : 0), 0)
    );

    return {
      sellerRecords: targetRecords,
      grandTotal,
      referenceNumber: refStr,
      billGeneratedAt: targetRecords[0]?.bill_generated_at || now,
    };
  }

  app.post('/api/orders/:groupId/seller-pricing', (req, res) => {
    const db = readDb();
    const { user, workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager', 'Operator'], res, 'enter item costs and generate order bills')) {
      return;
    }

    const groupId = req.params.groupId;
    const groupRecords = db.business_records.filter((r) => r.fulfillment_group_id === groupId);
    if (groupRecords.length === 0) {
      res.status(404).json({ error: 'Order group not found.' });
      return;
    }

    const sample = groupRecords[0];
    if (sample.seller_user_id && sample.seller_user_id !== user.id) {
      res.status(403).json({ error: 'Only the seller can enter item costs and generate the delivery bill.' });
      return;
    }
    if (sample.fulfillment_status && sample.fulfillment_status !== 'awaiting_delivery') {
      res.status(400).json({ error: 'Item costs are locked once delivery is finished.' });
      return;
    }

    const now = new Date().toISOString();
    const { items, reference_number } = req.body ?? {};
    const { sellerRecords, grandTotal, referenceNumber, billGeneratedAt } = applySellerOrderPricing(
      db,
      groupId,
      workspace.id,
      items,
      reference_number,
      now
    );

    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'order.bill_generated',
      resource_type: 'BusinessRecord',
      resource_id: groupId,
      details: `Entered item costs and generated bill totaling ₹${grandTotal.toLocaleString('en-IN')}${
        referenceNumber ? ` (Ref/PNR: ${referenceNumber})` : ''
      }.`,
    });

    writeDb(db);
    res.json({
      fulfillment_group_id: groupId,
      records: sellerRecords,
      grand_total: grandTotal,
      reference_number: referenceNumber,
      bill_generated_at: billGeneratedAt,
    });
  });

  app.patch('/api/orders/:groupId/reference', (req, res) => {
    const db = readDb();
    const { user, workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager', 'Operator'], res, 'update order reference numbers')) return;

    const groupId = req.params.groupId;
    const groupRecords = db.business_records.filter((r) => r.fulfillment_group_id === groupId);
    if (groupRecords.length === 0) {
      res.status(404).json({ error: 'Order group not found.' });
      return;
    }
    const isOrderParticipant = groupRecords.some(
      (r) => r.workspace_id === workspace.id || r.seller_user_id === user.id || r.buyer_user_id === user.id
    );
    if (!isOrderParticipant) {
      res.status(403).json({ error: 'Only participating buyer or seller parties can update this order reference.' });
      return;
    }

    const refNumber = typeof req.body?.reference_number === 'string' ? req.body.reference_number.trim() : '';
    const now = new Date().toISOString();
    for (const r of groupRecords) {
      r.reference_number = refNumber;
      r.updated_at = now;
    }

    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'order.reference_updated',
      resource_type: 'BusinessRecord',
      resource_id: groupId,
      details: `Updated order reference/PNR to "${refNumber || 'cleared'}" for order ${groupId}.`,
    });

    writeDb(db);
    res.json({ fulfillment_group_id: groupId, reference_number: refNumber });
  });

  // Two-step Order Fulfillment: Seller Finish Delivery -> Buyer Notification -> Buyer Finish
  app.post('/api/orders/:groupId/seller-finish', (req, res) => {
    const db = readDb();
    const { user, workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager', 'Operator'], res, 'mark orders as delivered')) return;

    const groupId = req.params.groupId;
    const groupRecords = db.business_records.filter((r) => r.fulfillment_group_id === groupId);
    if (groupRecords.length === 0) {
      res.status(404).json({ error: 'Order group not found.' });
      return;
    }

    const sample = groupRecords[0];
    if (sample.seller_user_id && sample.seller_user_id !== user.id) {
      res.status(403).json({ error: 'Only the seller can mark delivery as finished.' });
      return;
    }

    const now = new Date().toISOString();
    const { items, reference_number } = req.body ?? {};
    if (Array.isArray(items) || typeof reference_number === 'string') {
      applySellerOrderPricing(db, groupId, workspace.id, items, reference_number, now);
    }

    for (const r of groupRecords) {
      r.fulfillment_status = 'delivered_by_seller';
      r.seller_delivered_at = now;
      r.bill_generated_at = r.bill_generated_at || now;
      r.updated_at = now;
    }

    for (const act of db.action_items) {
      if (act.call_id === `order-${groupId}`) {
        act.status = 'Done';
      }
    }

    if (!Array.isArray(db.notifications)) {
      db.notifications = [];
    }
    for (const n of db.notifications) {
      if (n.fulfillment_group_id === groupId && n.type === 'order_to_deliver') {
        n.read = true;
      }
    }

    const buyerRec =
      groupRecords.find((r) => r.user_id === sample.buyer_user_id) ?? groupRecords[0];
    const buyerOrderRecs = groupRecords.filter((r) => r.workspace_id === buyerRec.workspace_id);
    const itemsSummary = buyerOrderRecs
      .map((r) => `${r.product_name || r.title}${r.quantity !== null ? ` (${r.quantity} ${r.unit})` : ''}`)
      .join(', ');
    const grandTotal = roundMoney(
      buyerOrderRecs.reduce((sum, r) => sum + (typeof r.total_amount === 'number' ? r.total_amount : 0), 0)
    );
    const refTag = buyerRec.reference_number ? ` · Ref/PNR: ${buyerRec.reference_number}` : '';
    const totalTag = grandTotal > 0 ? ` · Bill Total: ₹${grandTotal.toLocaleString('en-IN')}` : '';

    if (sample.buyer_user_id && buyerRec.workspace_id) {
      db.notifications.unshift({
        id: createId('notif'),
        user_id: sample.buyer_user_id,
        workspace_id: buyerRec.workspace_id,
        type: 'order_delivered',
        title: `${sample.seller_name || user.name} Delivered Your Order`,
        message: `${itemsSummary} delivered${totalTag}${refTag}. Receive the goods, settle payment, and tap Finish to enter into system.`,
        fulfillment_group_id: groupId,
        project_id: buyerRec.project_id,
        call_id: buyerRec.call_id.startsWith('order-') ? null : buyerRec.call_id,
        read: false,
        created_at: now,
      });

      db.action_items.unshift({
        id: createId('act'),
        call_id: buyerRec.call_id,
        project_id: buyerRec.project_id,
        workspace_id: buyerRec.workspace_id,
        title: `Confirm receipt & payment for ${sample.seller_name || user.name} delivery`,
        description: `Tap Finish in Projects or Call Summary after receiving goods and paying cash${totalTag}${refTag}.`,
        assigned_to: sample.buyer_name || 'Buyer',
        due_date: buyerRec.delivery_date || '',
        status: 'Open',
        created_at: now,
      });

      appendAuditLog(db, {
        workspace_id: buyerRec.workspace_id,
        actor_name: sample.seller_name || user.name,
        actor_role: 'Owner',
        action: 'order.delivered_by_seller',
        resource_type: 'BusinessRecord',
        resource_id: groupId,
        details: `${sample.seller_name || user.name} marked delivery finished (${itemsSummary}${totalTag}${refTag}).`,
      });
    }

    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'order.seller_finished',
      resource_type: 'BusinessRecord',
      resource_id: groupId,
      details: `Marked delivery finished for ${sample.buyer_name || 'buyer'} (Group ${groupId}${totalTag}${refTag}).`,
    });

    writeDb(db);
    res.json({
      fulfillment_group_id: groupId,
      fulfillment_status: 'delivered_by_seller',
      seller_delivered_at: now,
      grand_total: grandTotal,
      reference_number: buyerRec.reference_number || '',
    });
  });

  app.post('/api/orders/:groupId/buyer-finish', (req, res) => {
    const db = readDb();
    const { user, workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager', 'Operator'], res, 'confirm order completion')) return;

    const groupId = req.params.groupId;
    const groupRecords = db.business_records.filter((r) => r.fulfillment_group_id === groupId);
    if (groupRecords.length === 0) {
      res.status(404).json({ error: 'Order group not found.' });
      return;
    }

    const sample = groupRecords[0];
    if (sample.buyer_user_id && sample.buyer_user_id !== user.id) {
      res.status(403).json({ error: 'Only the buyer can confirm final receipt and payment.' });
      return;
    }
    if (sample.fulfillment_status !== 'delivered_by_seller' && sample.fulfillment_status !== 'completed') {
      res.status(400).json({ error: 'Wait for the seller to mark the delivery as finished first.' });
      return;
    }

    const now = new Date().toISOString();
    for (const r of groupRecords) {
      r.fulfillment_status = 'completed';
      r.business_status = 'Delivered';
      r.buyer_confirmed_at = now;
      r.updated_at = now;
    }

    for (const act of db.action_items) {
      if (
        act.workspace_id === workspace.id &&
        (act.call_id === sample.call_id || act.title.includes('Confirm receipt & payment'))
      ) {
        act.status = 'Done';
      }
    }

    if (!Array.isArray(db.notifications)) {
      db.notifications = [];
    }
    for (const n of db.notifications) {
      if (
        n.fulfillment_group_id === groupId &&
        (n.type === 'order_delivered' || n.type === 'order_awaiting_receipt')
      ) {
        n.read = true;
      }
    }

    const sellerRec = groupRecords.find((r) => r.seller_user_id && r.workspace_id !== workspace.id);
    if (sample.seller_user_id && sellerRec?.workspace_id) {
      const itemsSummary = groupRecords
        .filter((r) => r.workspace_id === sellerRec.workspace_id)
        .map((r) => r.product_name || r.title)
        .join(', ');

      db.notifications.unshift({
        id: createId('notif'),
        user_id: sample.seller_user_id,
        workspace_id: sellerRec.workspace_id,
        type: 'order_completed',
        title: `${sample.buyer_name || user.name} Confirmed Order & Payment`,
        message: `${itemsSummary} confirmed received & settled. Order entered into system.`,
        fulfillment_group_id: groupId,
        project_id: sellerRec.project_id,
        call_id: null,
        read: false,
        created_at: now,
      });

      appendAuditLog(db, {
        workspace_id: sellerRec.workspace_id,
        actor_name: sample.buyer_name || user.name,
        actor_role: 'Owner',
        action: 'order.completed_by_buyer',
        resource_type: 'BusinessRecord',
        resource_id: groupId,
        details: `${sample.buyer_name || user.name} confirmed delivery & cash payment.`,
      });
    }

    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'order.buyer_finished',
      resource_type: 'BusinessRecord',
      resource_id: groupId,
      details: `Confirmed receipt and payment completion for order ${groupId}.`,
    });

    writeDb(db);
    res.json({ fulfillment_group_id: groupId, fulfillment_status: 'completed', buyer_confirmed_at: now });
  });

  app.patch('/api/notifications/:id/read', (req, res) => {
    const db = readDb();
    const { user } = getActiveContext(req, db);
    const notif = (db.notifications ?? []).find(
      (n) => n.id === req.params.id && n.user_id === user.id
    );
    if (!notif) {
      res.status(404).json({ error: 'Notification not found.' });
      return;
    }
    notif.read = true;
    writeDb(db);
    res.json(notif);
  });

  // Bulk CSV Record Import
  app.post('/api/records/import', (req, res) => {
    const db = readDb();
    const { user, workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager', 'Operator'], res, 'import trade records')) return;

    const { rows } = req.body ?? {};
    if (!Array.isArray(rows) || rows.length === 0) {
      res.status(400).json({ error: 'Provide at least one parsed CSV row to import.' });
      return;
    }
    if (rows.length > 200) {
      res.status(400).json({ error: 'Maximum 200 rows per import.' });
      return;
    }

    const now = new Date().toISOString();
    const importCallId = createId('import');
    const wsProjectIds = new Set(
      db.projects.filter((p) => canAccessWorkspaceRecord(p.workspace_id, workspace.id)).map((p) => p.id)
    );
    const created: BusinessRecord[] = [];

    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      if (typeof row.project_id === 'string' && row.project_id && !wsProjectIds.has(row.project_id)) {
        res.status(403).json({ error: 'Import target project does not belong to the active workspace.' });
        return;
      }
      const productName = typeof row.product_name === 'string' ? row.product_name.trim() : '';
      const title = typeof row.title === 'string' && row.title.trim() ? row.title.trim() : productName;
      if (!title && !productName) continue;

      const qty = typeof row.quantity === 'number' && !Number.isNaN(row.quantity) ? row.quantity : null;
      const unitPrice = typeof row.unit_price === 'number' && !Number.isNaN(row.unit_price) ? row.unit_price : null;
      const total =
        typeof row.total_amount === 'number' && !Number.isNaN(row.total_amount)
          ? row.total_amount
          : qty !== null && unitPrice !== null
            ? Math.round(qty * unitPrice * 100) / 100
            : null;

      const recType: BusinessRecord['record_type'] =
        row.record_type === 'Order' ||
        row.record_type === 'Quote' ||
        row.record_type === 'Agreement' ||
        row.record_type === 'Inquiry'
          ? row.record_type
          : 'Order';

      const bizStatus: BusinessStatus =
        row.business_status === 'Discussed' ||
        row.business_status === 'Proposed' ||
        row.business_status === 'Negotiating' ||
        row.business_status === 'Agreed' ||
        row.business_status === 'Ordered' ||
        row.business_status === 'Delivered' ||
        row.business_status === 'Cancelled'
          ? row.business_status
          : 'Ordered';

      const rec: BusinessRecord = {
        id: createId('rec'),
        user_id: user.id,
        workspace_id: workspace.id,
        call_id: importCallId,
        project_id: typeof row.project_id === 'string' && row.project_id ? row.project_id : null,
        record_type: recType,
        title: title || productName,
        product_name: productName || title,
        product_specifications:
          typeof row.product_specifications === 'string' ? row.product_specifications.trim() : 'Imported CSV record',
        quantity: qty,
        unit: typeof row.unit === 'string' ? row.unit.trim() : 'kg',
        unit_price: unitPrice,
        currency: typeof row.currency === 'string' && row.currency.trim() ? row.currency.trim() : 'INR',
        total_amount: total,
        delivery_date: typeof row.delivery_date === 'string' ? row.delivery_date.trim() : '',
        payment_terms: typeof row.payment_terms === 'string' ? row.payment_terms.trim() : '',
        business_status: bizStatus,
        approval_status: member.role === 'Owner' || member.role === 'Manager' ? 'Approved' : 'Under Review',
        uncertainty_notes: '',
        created_at: now,
        updated_at: now,
      };
      created.push(rec);
    }

    if (created.length === 0) {
      res.status(400).json({ error: 'No valid product rows found in CSV.' });
      return;
    }

    db.business_records.unshift(...created);
    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'records.csv_imported',
      resource_type: 'BusinessRecord',
      resource_id: importCallId,
      details: `Imported ${created.length} trade record(s) from CSV.`,
    });
    writeDb(db);
    res.status(201).json({ imported: created.length, records: created });
  });

  // Toggle action item status
  app.patch('/api/action-items/:id', (req, res) => {
    const db = readDb();
    const { workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager', 'Operator'], res, 'update action items')) return;

    const item = db.action_items.find((a) => a.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: 'Action item not found.' });
      return;
    }
    if (!canAccessWorkspaceRecord(item.workspace_id, workspace.id)) {
      res.status(403).json({ error: 'You do not have permission to update action items in another workspace.' });
      return;
    }
    if (req.body?.status === 'Done' || req.body?.status === 'Open') {
      item.status = req.body.status;
    }
    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'action_item.updated',
      resource_type: 'ActionItem',
      resource_id: item.id,
      details: `Marked "${item.title}" as ${item.status}.`,
    });
    writeDb(db);
    res.json(item);
  });

  // --- Projects ---
  app.post('/api/projects', (req, res) => {
    const db = readDb();
    const { user, workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager', 'Operator'], res, 'create projects')) return;

    const { name, description, notes } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'Project name is required.' });
      return;
    }
    const now = new Date().toISOString();
    const project = {
      id: createId('proj'),
      user_id: user.id,
      workspace_id: workspace.id,
      name: name.trim(),
      description: typeof description === 'string' ? description.trim() : '',
      status: 'Active' as const,
      notes: typeof notes === 'string' ? notes.trim() : '',
      created_at: now,
      updated_at: now,
    };
    db.projects.unshift(project);
    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'project.created',
      resource_type: 'Project',
      resource_id: project.id,
      details: `Created project "${project.name}".`,
    });
    writeDb(db);
    res.status(201).json(project);
  });

  app.patch('/api/projects/:id', (req, res) => {
    const db = readDb();
    const { workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager', 'Operator'], res, 'edit projects')) return;

    const project = db.projects.find((p) => p.id === req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    if (!canAccessWorkspaceRecord(project.workspace_id, workspace.id)) {
      res.status(403).json({ error: 'You do not have permission to edit projects in another workspace.' });
      return;
    }
    const { name, description, notes, status } = req.body ?? {};
    if (typeof name === 'string' && name.trim()) project.name = name.trim();
    if (typeof description === 'string') project.description = description.trim();
    if (typeof notes === 'string') project.notes = notes.trim();
    if (status === 'Active' || status === 'On Hold' || status === 'Completed') {
      project.status = status;
    }
    project.updated_at = new Date().toISOString();
    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'project.updated',
      resource_type: 'Project',
      resource_id: project.id,
      details: `Updated project "${project.name}" (${project.status}).`,
    });
    writeDb(db);
    res.json(project);
  });

  app.post('/api/projects/:id/calls', (req, res) => {
    const db = readDb();
    const { user, workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager', 'Operator'], res, 'link calls to projects')) return;

    const project = db.projects.find((p) => p.id === req.params.id);
    const callId = req.body?.call_id;
    const call = db.calls.find((c) => c.id === callId);
    if (!project || !call) {
      res.status(404).json({ error: 'Project or call not found.' });
      return;
    }
    if (!canAccessWorkspaceRecord(project.workspace_id, workspace.id)) {
      res.status(403).json({ error: 'You do not have permission to modify projects in another workspace.' });
      return;
    }
    if (!canAccessCall(db, call, user.id, workspace.id)) {
      res.status(403).json({ error: 'You do not have access to link this call.' });
      return;
    }
    const now = new Date().toISOString();
    if (!call.project_id || call.workspace_id === project.workspace_id) {
      call.project_id = project.id;
    } else if (call.workspace_id !== project.workspace_id) {
      call.participant_user_id = call.participant_user_id || user.id;
      call.participant_workspace_id = call.participant_workspace_id || project.workspace_id || workspace.id;
    }
    const exists = db.project_call_links.some(
      (l) => l.project_id === project.id && l.call_id === call.id
    );
    if (!exists) {
      db.project_call_links.push({
        id: createId('link'),
        project_id: project.id,
        call_id: call.id,
        created_at: now,
      });
    }
    for (const rec of db.business_records) {
      if (rec.call_id === call.id && (!rec.workspace_id || rec.workspace_id === project.workspace_id)) {
        rec.project_id = project.id;
      }
    }
    for (const act of db.action_items) {
      if (act.call_id === call.id && (!act.workspace_id || act.workspace_id === project.workspace_id)) {
        act.project_id = project.id;
      }
    }
    project.updated_at = now;
    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'project.call_linked',
      resource_type: 'Project',
      resource_id: project.id,
      details: `Linked call (${call.room_code}) to "${project.name}".`,
    });
    writeDb(db);
    res.json({ linked: true, project_id: project.id, call_id: call.id });
  });

  // Delete call & associated items (privacy / data deletion control)
  app.delete('/api/calls/:id', (req, res) => {
    const db = readDb();
    const { user, workspace, member } = getActiveContext(req, db);
    if (!requireRole(member, ['Owner', 'Manager'], res, 'delete calls')) return;

    const idx = db.calls.findIndex((c) => c.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Call not found.' });
      return;
    }
    if (!isCallOwnerOrCaller(db.calls[idx], user.id, workspace.id)) {
      res.status(403).json({ error: 'Only the call owner workspace can delete this call.' });
      return;
    }
    const callId = req.params.id;
    const [removedCall] = db.calls.splice(idx, 1);
    db.call_transcripts = db.call_transcripts.filter((t) => t.call_id !== callId);
    db.call_summaries = db.call_summaries.filter((s) => s.call_id !== callId);
    db.business_records = db.business_records.filter((r) => r.call_id !== callId);
    db.action_items = db.action_items.filter((a) => a.call_id !== callId);
    db.project_call_links = db.project_call_links.filter((l) => l.call_id !== callId);

    // Clean up any saved recording files safely (both caller and participant)
    for (const key of [callId, `${callId}-participant`]) {
      for (const ext of ['webm', 'mp4', 'ogg', 'mp3', 'wav']) {
        try {
          const recPath = resolveRecordingPath(key, ext);
          if (fs.existsSync(recPath)) fs.unlinkSync(recPath);
        } catch {
          // ignore
        }
      }
    }

    appendAuditLog(db, {
      workspace_id: workspace.id,
      actor_name: member.name,
      actor_role: member.role,
      action: 'call.deleted',
      resource_type: 'CallSession',
      resource_id: callId,
      details: `Deleted call with ${removedCall.contact_name} and associated records.`,
    });

    writeDb(db);
    res.json({ deleted: true });
  });

  // --- Audit Logs & Usage ---
  app.get('/api/audit-logs', (req, res) => {
    const db = readDb();
    const { workspace } = getActiveContext(req, db);
    const logs = db.audit_logs.filter((a) => a.workspace_id === workspace.id);
    res.json(logs);
  });

  app.get('/api/usage', (req, res) => {
    const db = readDb();
    res.json({
      usage_metrics: db.usage_metrics,
      rate_limit: getRateLimitSnapshot(getClientKey(req)),
    });
  });

  // --- Vite Dev / Production Static Serving ---
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`VyaparVoice server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start VyaparVoice server:', err);
  process.exit(1);
});
