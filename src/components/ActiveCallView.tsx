import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  FileText,
  Info,
  Languages,
  Loader2,
  Mic,
  MicOff,
  Pause,
  PhoneOff,
  Play,
  Radio,
  Send,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  Wifi,
} from 'lucide-react';
import type {
  CallSession,
  CallTranscriptSegment,
  LanguageOrAuto,
  SupportedLanguage,
  TeamMember,
  UserProfile,
} from '../types';
import { formatDuration, getLanguageLabel } from '../lib/format';
import { apiFetch } from '../lib/api';
import {
  endCallFs,
  saveCallRecordingMetaFs,
  saveCallTranscriptSegmentFs,
} from '../lib/firestoreStore';

interface ActiveCallViewProps {
  call: CallSession;
  user: UserProfile;
  actor?: TeamMember;
  role: 'caller' | 'participant';
  initialTranscripts: CallTranscriptSegment[];
  onCallEnded: (callId: string) => void;
}

interface RtcConfigResponse {
  mode: 'livekit+webrtc' | 'webrtc-p2p';
  livekitUrl: string | null;
  livekitToken: string | null;
  iceServers: RTCIceServer[];
}

interface PeerInfo {
  clientId?: string;
  role: string;
  name: string;
}

const QUICK_PHRASES: Record<SupportedLanguage, string[]> = {
  en: [
    'Please share your best price per unit.',
    'Can you confirm the delivery date?',
    'Please send the quality report.',
    'Agreed, let us proceed with this order.',
  ],
  ta: [
    'ஒரு மூட்டைக்கு சிறந்த விலை என்ன?',
    'டெலிவரி தேதியை உறுதி செய்ய முடியுமா?',
    'தரச் சான்றிதழ் அனுப்பவும்.',
    'சரி, இந்த ஆர்டரை உறுதி செய்கிறோம்.',
  ],
  hi: [
    'कृपया प्रति यूनिट सबसे अच्छा भाव बताएं।',
    'क्या आप डिलीवरी की तारीख कन्फर्म कर सकते हैं?',
    'कृपया क्वालिटी रिपोर्ट भेजें।',
    'ठीक है, इस ऑर्डर को आगे बढ़ाते हैं।',
  ],
};

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      resolve(result.split(',')[1] ?? '');
    };
    reader.onerror = () => resolve('');
    reader.readAsDataURL(blob);
  });
}

function pickSupportedAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return '';
}

const VAD_SPEECH_RMS = 0.004;
const VAD_SILENCE_MS = 650;
const VAD_MAX_UTTERANCE_MS = 10000;

export function ActiveCallView({
  call,
  user,
  actor,
  role,
  initialTranscripts,
  onCallEnded,
}: ActiveCallViewProps) {
  const effectiveWorkspaceId = call.workspace_id || actor?.workspace_id || '';
  const effectiveActor: TeamMember = actor ?? {
    id: 'mem-active',
    workspace_id: effectiveWorkspaceId,
    name: user.name,
    email: user.email,
    phone: user.phone || '',
    role: 'Owner',
    preferred_language: user.preferred_language,
    status: 'Active',
    created_at: call.created_at,
  };
  const [transcripts, setTranscripts] = useState<CallTranscriptSegment[]>(initialTranscripts);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [muted, setMuted] = useState<boolean>(false);
  const [speakerOn, setSpeakerOn] = useState<boolean>(user.preferences?.auto_speak ?? true);
  const [wsConnected, setWsConnected] = useState<boolean>(false);
  const [peersCount, setPeersCount] = useState<number>(1);
  const [showInfo, setShowInfo] = useState<boolean>(false);
  const [showOriginalOnly, setShowOriginalOnly] = useState<boolean>(false);
  const [activeSpeakerRole, setActiveSpeakerRole] = useState<'caller' | 'participant'>(role);
  const [autoDetect, setAutoDetect] = useState<boolean>(
    role === 'caller' ? Boolean(call.auto_detect_language) : false
  );
  const [isLiveActive, setIsLiveActive] = useState<boolean>(false);
  const [isCapturingSpeech, setIsCapturingSpeech] = useState<boolean>(false);
  const [liveLevel, setLiveLevel] = useState<number>(0);
  const [isProcessingTurn, setIsProcessingTurn] = useState<boolean>(false);
  const [draftText, setDraftText] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [copiedInvite, setCopiedInvite] = useState<boolean>(false);
  const [ending, setEnding] = useState<boolean>(false);
  const [cachedAudioIds, setCachedAudioIds] = useState<Record<string, boolean>>({});

  // WebRTC P2P & Recording state
  const [rtcMode, setRtcMode] = useState<'webrtc-p2p' | 'livekit+webrtc'>('webrtc-p2p');
  const [rtcStatus, setRtcStatus] = useState<'idle' | 'connecting' | 'connected'>('idle');
  const [isRecordingCall, setIsRecordingCall] = useState<boolean>(false);
  const [recordingPaused, setRecordingPaused] = useState<boolean>(false);

  const clientIdRef = useRef<string>(
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `cli_${Math.random().toString(36).slice(2)}`
  );
  const speakerOnRef = useRef<boolean>(speakerOn);
  speakerOnRef.current = speakerOn;
  const mutedRef = useRef<boolean>(muted);
  mutedRef.current = muted;
  const peersCountRef = useRef<number>(peersCount);
  peersCountRef.current = peersCount;
  const activeSpeakerRoleRef = useRef<'caller' | 'participant'>(activeSpeakerRole);
  activeSpeakerRoleRef.current = activeSpeakerRole;
  const autoDetectRef = useRef<boolean>(role === 'caller' ? autoDetect : false);
  autoDetectRef.current = role === 'caller' ? autoDetect : false;
  const elapsedSecondsRef = useRef<number>(elapsedSeconds);
  elapsedSecondsRef.current = elapsedSeconds;
  const wsConnectedRef = useRef<boolean>(wsConnected);
  wsConnectedRef.current = wsConnected;
  const isLiveActiveRef = useRef<boolean>(false);
  const isStartingLiveRef = useRef<boolean>(false);
  const autoStartedCallIdRef = useRef<string>('');
  const userNameRef = useRef<string>(user.name);
  userNameRef.current = user.name;
  const contactNameRef = useRef<string>(call.contact_name);
  contactNameRef.current = call.contact_name;

  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const audioCacheRef = useRef<Record<string, { base64Wav: string; mimeType: string }>>({});
  const wsRef = useRef<WebSocket | null>(null);

  // WebRTC P2P refs
  const rtcConfigRef = useRef<RtcConfigResponse | null>(null);
  const rtcPeersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const remoteAudioElsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const remoteStreamsRef = useRef<Map<string, MediaStream>>(new Map());

  // Full-Call Recording Mix refs
  const recAudioCtxRef = useRef<AudioContext | null>(null);
  const recDestRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const recConnectedStreamsRef = useRef<WeakSet<MediaStream>>(new WeakSet());
  const callRecorderRef = useRef<MediaRecorder | null>(null);
  const callRecChunksRef = useRef<BlobPart[]>([]);
  const callRecMimeRef = useRef<string>('audio/webm');

  // Web Audio playback state
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const playbackSuppressUntilRef = useRef<number>(0);

  // Mic, MediaRecorder & AnalyserNode VAD refs
  const micStreamRef = useRef<MediaStream | null>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const micSourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const vadIntervalRef = useRef<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const shouldSendOnStopRef = useRef<boolean>(false);
  const stopSpeakerRoleRef = useRef<'caller' | 'participant'>(role);
  const heardSpeechRef = useRef<boolean>(false);
  const silenceMsRef = useRef<number>(0);
  const segmentStartMsRef = useRef<number>(0);
  const turnQueuePromiseRef = useRef<Promise<void>>(Promise.resolve());
  const pendingTurnsCountRef = useRef<number>(0);
  const pendingStopResolveRef = useRef<(() => void) | null>(null);
  const activeFlushPromiseRef = useRef<Promise<void>>(Promise.resolve());

  // Attach any stream (local mic or remote peer) into the full-call recording mixer
  const connectStreamToCallRecorder = useCallback(
    (stream: MediaStream) => {
      if (!call.consent_transcription) return;
      if (recConnectedStreamsRef.current.has(stream)) return;

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx || typeof MediaRecorder === 'undefined') return;

      if (!recAudioCtxRef.current || recAudioCtxRef.current.state === 'closed') {
        recAudioCtxRef.current = new AudioCtx();
        recDestRef.current = recAudioCtxRef.current.createMediaStreamDestination();
      }
      const ctx = recAudioCtxRef.current;
      const dest = recDestRef.current;
      if (!ctx || !dest) return;

      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }

      try {
        const src = ctx.createMediaStreamSource(stream);
        src.connect(dest);
        recConnectedStreamsRef.current.add(stream);
      } catch {
        // stream may have no audio tracks yet
      }

      if (!callRecorderRef.current && dest.stream.getAudioTracks().length > 0) {
        const chosenMime = pickSupportedAudioMimeType();
        try {
          const rec = chosenMime
            ? new MediaRecorder(dest.stream, { mimeType: chosenMime })
            : new MediaRecorder(dest.stream);
          callRecMimeRef.current = (rec.mimeType || chosenMime || 'audio/webm').split(';')[0];
          rec.ondataavailable = (ev) => {
            if (ev.data.size > 0) callRecChunksRef.current.push(ev.data);
          };
          rec.start(1000);
          callRecorderRef.current = rec;
          setIsRecordingCall(true);
          setRecordingPaused(false);
        } catch {
          // ignore MediaRecorder errors
        }
      }
    },
    [call.consent_transcription]
  );

  const finalizeCallRecordingBlob = useCallback(async (): Promise<{
    base64: string;
    mimeType: string;
  } | null> => {
    const rec = callRecorderRef.current;
    if (!rec) {
      if (callRecChunksRef.current.length === 0) return null;
      const fallbackBlob = new Blob(callRecChunksRef.current, { type: callRecMimeRef.current });
      if (fallbackBlob.size < 400) return null;
      const base64 = await blobToBase64(fallbackBlob);
      return base64 ? { base64, mimeType: callRecMimeRef.current } : null;
    }

    await new Promise<void>((resolve) => {
      if (rec.state === 'inactive') {
        resolve();
        return;
      }
      const prevStop = rec.onstop;
      rec.onstop = (ev) => {
        if (typeof prevStop === 'function') prevStop.call(rec, ev);
        resolve();
      };
      try {
        rec.stop();
      } catch {
        resolve();
      }
    });

    callRecorderRef.current = null;
    setIsRecordingCall(false);
    setRecordingPaused(false);

    if (callRecChunksRef.current.length === 0) return null;
    const blob = new Blob(callRecChunksRef.current, { type: callRecMimeRef.current });
    if (blob.size < 400) return null;
    const base64 = await blobToBase64(blob);
    return base64 ? { base64, mimeType: callRecMimeRef.current } : null;
  }, []);

  const ensureOutputAudioCtx = useCallback(async () => {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    if (!outputAudioCtxRef.current || outputAudioCtxRef.current.state === 'closed') {
      try {
        outputAudioCtxRef.current = new AudioCtx({ sampleRate: 24000 });
      } catch {
        outputAudioCtxRef.current = new AudioCtx();
      }
      nextStartTimeRef.current = 0;
    }
    if (outputAudioCtxRef.current.state === 'suspended') {
      try {
        await outputAudioCtxRef.current.resume();
      } catch {
        // ignore resume errors outside gesture
      }
    }
    return outputAudioCtxRef.current;
  }, []);

  const stopAllAudioPlayback = useCallback(() => {
    for (const source of activeSourcesRef.current) {
      try {
        source.stop();
      } catch {
        // already stopped
      }
    }
    activeSourcesRef.current.clear();
    playbackSuppressUntilRef.current = 0;
    if (outputAudioCtxRef.current) {
      nextStartTimeRef.current = outputAudioCtxRef.current.currentTime;
    } else {
      nextStartTimeRef.current = 0;
    }
  }, []);

  const shouldPlayForSpeakerRole = useCallback(
    (incomingSpeakerRole: 'caller' | 'participant') => {
      if (!speakerOnRef.current) return false;
      if (peersCountRef.current <= 1) return true;
      return incomingSpeakerRole !== role;
    },
    [role]
  );

  const playWavBase64 = useCallback(
    async (base64Wav: string, mimeType = 'audio/wav', force = false) => {
      if (!base64Wav) return;
      if (!force && !speakerOnRef.current) return;

      try {
        const ctx = await ensureOutputAudioCtx();
        if (ctx) {
          const bytes = base64ToUint8Array(base64Wav);
          const copy = new Uint8Array(bytes).buffer;
          const decoded = await ctx.decodeAudioData(copy);
          const source = ctx.createBufferSource();
          source.buffer = decoded;
          source.connect(ctx.destination);

          const startAt = Math.max(ctx.currentTime + 0.02, nextStartTimeRef.current);
          nextStartTimeRef.current = startAt + decoded.duration;

          const endWallMs =
            Date.now() + Math.max(0, startAt - ctx.currentTime + decoded.duration) * 1000 + 450;
          playbackSuppressUntilRef.current = Math.max(playbackSuppressUntilRef.current, endWallMs);

          activeSourcesRef.current.add(source);
          source.onended = () => {
            activeSourcesRef.current.delete(source);
          };
          source.start(startAt);
          return;
        }
      } catch {
        // Fallback to HTMLAudioElement if decodeAudioData fails
      }

      playbackSuppressUntilRef.current = Date.now() + 2500;
      const audio = new Audio(`data:${mimeType};base64,${base64Wav}`);
      audio.onended = () => {
        playbackSuppressUntilRef.current = Date.now() + 300;
      };
      void audio.play().catch(() => {
        playbackSuppressUntilRef.current = 0;
      });
    },
    [ensureOutputAudioCtx]
  );

  const cacheSegmentAudio = useCallback(
    (segmentId: string, audio: { base64Wav: string; mimeType: string }) => {
      audioCacheRef.current[segmentId] = audio;
      setCachedAudioIds((prev) => (prev[segmentId] ? prev : { ...prev, [segmentId]: true }));
    },
    []
  );

  // WebRTC Peer Connection Management
  const closePeerConnection = useCallback((peerId: string) => {
    const pc = rtcPeersRef.current.get(peerId);
    if (pc) {
      try {
        pc.close();
      } catch {
        // ignore
      }
      rtcPeersRef.current.delete(peerId);
    }
    const audioEl = remoteAudioElsRef.current.get(peerId);
    if (audioEl) {
      audioEl.srcObject = null;
      audioEl.remove();
      remoteAudioElsRef.current.delete(peerId);
    }
    remoteStreamsRef.current.delete(peerId);
    if (rtcPeersRef.current.size === 0) {
      setRtcStatus('idle');
    }
  }, []);

  const createPeerConnection = useCallback(
    (peerId: string): RTCPeerConnection | null => {
      if (typeof RTCPeerConnection === 'undefined') return null;
      const existing = rtcPeersRef.current.get(peerId);
      if (existing) return existing;

      const iceServers = rtcConfigRef.current?.iceServers ?? [
        { urls: 'stun:stun.l.google.com:19302' },
      ];
      const pc = new RTCPeerConnection({ iceServers });
      rtcPeersRef.current.set(peerId, pc);
      setRtcStatus('connecting');

      if (micStreamRef.current) {
        for (const track of micStreamRef.current.getAudioTracks()) {
          pc.addTrack(track, micStreamRef.current);
        }
      }

      pc.onicecandidate = (ev) => {
        if (ev.candidate && wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: 'rtc:ice-candidate',
              targetClientId: peerId,
              candidate: ev.candidate.toJSON(),
            })
          );
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected') {
          setRtcStatus('connected');
        } else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          closePeerConnection(peerId);
        }
      };

      pc.ontrack = (ev) => {
        const stream = ev.streams[0] ?? new MediaStream([ev.track]);
        remoteStreamsRef.current.set(peerId, stream);
        connectStreamToCallRecorder(stream);

        let audioEl = remoteAudioElsRef.current.get(peerId);
        if (!audioEl) {
          audioEl = document.createElement('audio');
          audioEl.autoplay = true;
          audioEl.setAttribute('playsinline', 'true');
          audioEl.style.display = 'none';
          document.body.appendChild(audioEl);
          remoteAudioElsRef.current.set(peerId, audioEl);
        }
        audioEl.srcObject = stream;
        audioEl.muted = !speakerOnRef.current;
        void audioEl.play().catch(() => {
          // autoplay policy fallback
        });
        setRtcStatus('connected');
      };

      return pc;
    },
    [closePeerConnection, connectStreamToCallRecorder]
  );

  const sendRtcOfferToPeer = useCallback(
    async (peerId: string) => {
      const pc = createPeerConnection(peerId);
      if (!pc || wsRef.current?.readyState !== WebSocket.OPEN) return;
      try {
        const offer = await pc.createOffer({ offerToReceiveAudio: true });
        await pc.setLocalDescription(offer);
        wsRef.current.send(
          JSON.stringify({
            type: 'rtc:offer',
            targetClientId: peerId,
            sdp: pc.localDescription,
          })
        );
      } catch {
        // ignore negotiation failure
      }
    },
    [createPeerConnection]
  );

  const submitTurn = useCallback(
    async (payload: {
      text?: string;
      audioBase64?: string;
      mimeType?: string;
      spRole?: 'caller' | 'participant';
    }) => {
      const spRole = payload.spRole ?? activeSpeakerRoleRef.current;
      const effectiveAutoDetect = role === 'caller' && autoDetectRef.current;
      const spLang: LanguageOrAuto = effectiveAutoDetect
        ? 'auto'
        : spRole === 'caller'
          ? call.source_language
          : call.target_language;
      const lsLang: SupportedLanguage =
        spRole === 'caller' ? call.target_language : call.source_language;
      const spName =
        spRole === role
          ? userNameRef.current
          : spRole === 'participant'
            ? contactNameRef.current
            : 'Caller';

      pendingTurnsCountRef.current += 1;
      setIsProcessingTurn(true);
      setErrorMsg('');

      try {
        const response = await apiFetch(`/api/calls/${call.id}/turn`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            speaker_role: spRole,
            speaker_name: spName,
            source_language: spLang,
            target_language: lsLang,
            text: payload.text,
            audio_base64: payload.audioBase64,
            audio_mime_type: payload.mimeType,
            timestamp_seconds: elapsedSecondsRef.current,
            synthesize_audio: speakerOnRef.current,
            call_context: {
              contact_name: call.contact_name,
              contact_business: call.contact_business,
              room_code: call.room_code,
              started_at: call.started_at,
              source_language: call.source_language,
              target_language: call.target_language,
              consent_transcription: call.consent_transcription,
              preserve_numbers: user.preferences?.preserve_numbers ?? true,
              user_name: user.name,
            },
          }),
        });
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.error || 'Translation request failed.');
        }
        if (data.skipped) {
          return;
        }
        if (data.segment) {
          setTranscripts((prev) =>
            prev.some((t) => t.id === data.segment.id) ? prev : [...prev, data.segment]
          );
          if (call.consent_transcription) {
            void saveCallTranscriptSegmentFs(call, data.segment).catch(() => {
              // ignore transient transcript write errors during live stream
            });
          }
          if (data.audio?.base64Wav) {
            cacheSegmentAudio(data.segment.id, data.audio);
            if (!wsConnectedRef.current && shouldPlayForSpeakerRole(data.segment.speaker_role)) {
              void playWavBase64(data.audio.base64Wav, data.audio.mimeType);
            }
          }
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to translate speech.');
      } finally {
        pendingTurnsCountRef.current = Math.max(0, pendingTurnsCountRef.current - 1);
        if (pendingTurnsCountRef.current === 0) {
          setIsProcessingTurn(false);
        }
      }
    },
    [
      call,
      user.name,
      user.preferences?.preserve_numbers,
      role,
      cacheSegmentAudio,
      playWavBase64,
      shouldPlayForSpeakerRole,
    ]
  );

  const submitTurnRef = useRef(submitTurn);
  submitTurnRef.current = submitTurn;

  const startRecorderSegment = useCallback(() => {
    const stream = micStreamRef.current;
    if (!stream || !isLiveActiveRef.current) return;

    const hasLiveTrack = stream.getAudioTracks().some((t) => t.readyState === 'live');
    if (!hasLiveTrack) return;

    const chosenMime = pickSupportedAudioMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = chosenMime
        ? new MediaRecorder(stream, { mimeType: chosenMime })
        : new MediaRecorder(stream);
    } catch {
      recorder = new MediaRecorder(stream);
    }

    const chunks: BlobPart[] = [];
    const effectiveMime = (recorder.mimeType || chosenMime || 'audio/webm').split(';')[0];

    heardSpeechRef.current = false;
    silenceMsRef.current = 0;
    segmentStartMsRef.current = Date.now();
    shouldSendOnStopRef.current = false;
    stopSpeakerRoleRef.current = activeSpeakerRoleRef.current;
    setIsCapturingSpeech(false);

    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data);
    };

    recorder.onerror = () => {
      const resolveStop = pendingStopResolveRef.current;
      pendingStopResolveRef.current = null;
      resolveStop?.();
    };

    recorder.onstop = () => {
      const shouldSend = shouldSendOnStopRef.current;
      const roleForSegment = stopSpeakerRoleRef.current;
      const resolveStop = pendingStopResolveRef.current;
      pendingStopResolveRef.current = null;
      const blob = new Blob(chunks, { type: effectiveMime });

      if (shouldSend && blob.size >= 800) {
        const reader = new FileReader();
        let resolveTurnQueued!: () => void;
        const queued = new Promise<void>((resolve) => {
          resolveTurnQueued = resolve;
        });
        turnQueuePromiseRef.current = turnQueuePromiseRef.current.then(() => queued);

        reader.onloadend = () => {
          const result = typeof reader.result === 'string' ? reader.result : '';
          const base64 = result.split(',')[1] ?? '';
          // Now turnQueuePromiseRef holds the queued promise; safe to resolve stop wait
          resolveStop?.();
          if (base64) {
            void submitTurnRef
              .current({
                audioBase64: base64,
                mimeType: effectiveMime,
                spRole: roleForSegment,
              })
              .finally(resolveTurnQueued);
          } else {
            resolveTurnQueued();
          }
        };
        reader.onerror = () => {
          resolveStop?.();
          resolveTurnQueued();
        };
        reader.readAsDataURL(blob);
      } else {
        resolveStop?.();
      }

      if (isLiveActiveRef.current && micStreamRef.current) {
        try {
          startRecorderSegment();
        } catch {
          // ignore restart error if stream ended
        }
      }
    };

    mediaRecorderRef.current = recorder;
    recorder.start(250);
  }, []);

  const flushRecorderSegment = useCallback(
    (sendAudio: boolean, overrideRole?: 'caller' | 'participant'): Promise<void> => {
      const rec = mediaRecorderRef.current;
      if (!rec || rec.state === 'inactive') {
        heardSpeechRef.current = false;
        silenceMsRef.current = 0;
        setIsCapturingSpeech(false);
        return Promise.resolve();
      }
      shouldSendOnStopRef.current = sendAudio;
      stopSpeakerRoleRef.current = overrideRole ?? activeSpeakerRoleRef.current;

      const flushPromise = new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve();
        };
        pendingStopResolveRef.current = finish;
        window.setTimeout(finish, 1500);
      });
      activeFlushPromiseRef.current = flushPromise;

      try {
        rec.stop();
      } catch {
        const resolveStop = pendingStopResolveRef.current;
        pendingStopResolveRef.current = null;
        resolveStop?.();
      }
      mediaRecorderRef.current = null;
      heardSpeechRef.current = false;
      silenceMsRef.current = 0;
      setIsCapturingSpeech(false);
      return flushPromise;
    },
    []
  );

  const stopLiveVoice = useCallback(
    async (flush = true) => {
      isLiveActiveRef.current = false;
      setIsLiveActive(false);
      setLiveLevel(0);

      if (vadIntervalRef.current) {
        window.clearInterval(vadIntervalRef.current);
        vadIntervalRef.current = null;
      }

      const flushWait = flushRecorderSegment(flush);

      if (micSourceNodeRef.current) {
        try {
          micSourceNodeRef.current.disconnect();
        } catch {
          // ignore
        }
        micSourceNodeRef.current = null;
      }
      analyserRef.current = null;

      if (inputAudioCtxRef.current && inputAudioCtxRef.current.state !== 'closed') {
        void inputAudioCtxRef.current.close().catch(() => {
          // ignore
        });
      }
      inputAudioCtxRef.current = null;

      // Wait for recorder.onstop to read buffered blob before stopping stream tracks
      await flushWait;

      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((track) => track.stop());
        micStreamRef.current = null;
      }
    },
    [flushRecorderSegment]
  );

  // Sync mute state with live mic stream tracks (for P2P WebRTC audio)
  useEffect(() => {
    if (micStreamRef.current) {
      for (const track of micStreamRef.current.getAudioTracks()) {
        track.enabled = !muted;
      }
    }
  }, [muted]);

  // Fetch WebRTC / LiveKit configuration on mount
  useEffect(() => {
    const displayName = role === 'caller' ? userNameRef.current : contactNameRef.current;
    apiFetch(
      `/api/rtc/config?room=${encodeURIComponent(call.room_code)}&clientId=${encodeURIComponent(
        clientIdRef.current
      )}&name=${encodeURIComponent(displayName)}`
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((cfg: RtcConfigResponse | null) => {
        if (cfg) {
          rtcConfigRef.current = cfg;
          setRtcMode(cfg.mode);
        }
      })
      .catch(() => {
        // fallback STUN default
      });
  }, [call.room_code, role]);

  useEffect(() => {
    const startMs = new Date(call.started_at).getTime();
    const tick = () => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startMs) / 1000)));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [call.started_at]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcripts, isCapturingSpeech, isProcessingTurn]);

  // Keep latest callbacks in refs so the WebSocket + mic session NEVER tears down on parent re-renders
  const onCallEndedRef = useRef(onCallEnded);
  onCallEndedRef.current = onCallEnded;
  const shouldPlayForSpeakerRoleRef = useRef(shouldPlayForSpeakerRole);
  shouldPlayForSpeakerRoleRef.current = shouldPlayForSpeakerRole;
  const playWavBase64Ref = useRef(playWavBase64);
  playWavBase64Ref.current = playWavBase64;
  const cacheSegmentAudioRef = useRef(cacheSegmentAudio);
  cacheSegmentAudioRef.current = cacheSegmentAudio;
  const createPeerConnectionRef = useRef(createPeerConnection);
  createPeerConnectionRef.current = createPeerConnection;
  const closePeerConnectionRef = useRef(closePeerConnection);
  closePeerConnectionRef.current = closePeerConnection;
  const sendRtcOfferToPeerRef = useRef(sendRtcOfferToPeer);
  sendRtcOfferToPeerRef.current = sendRtcOfferToPeer;
  const stopLiveVoiceRef = useRef(stopLiveVoice);
  stopLiveVoiceRef.current = stopLiveVoice;
  const stopAllAudioPlaybackRef = useRef(stopAllAudioPlayback);
  stopAllAudioPlaybackRef.current = stopAllAudioPlayback;
  const finalizeCallRecordingBlobRef = useRef(finalizeCallRecordingBlob);
  finalizeCallRecordingBlobRef.current = finalizeCallRecordingBlob;

  useEffect(() => {
    let closedByUser = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;

    const connect = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const displayName = role === 'caller' ? userNameRef.current : contactNameRef.current;
      const wsUrl = `${protocol}//${window.location.host}/ws/call?room=${encodeURIComponent(
        call.room_code
      )}&role=${role}&name=${encodeURIComponent(displayName)}&clientId=${encodeURIComponent(
        clientIdRef.current
      )}`;

      ws = new WebSocket(wsUrl);
      wsRef.current = ws;
      ws.onopen = () => {
        wsConnectedRef.current = true;
        setWsConnected(true);
      };
      ws.onclose = () => {
        wsConnectedRef.current = false;
        setWsConnected(false);
        if (!closedByUser) {
          reconnectTimer = window.setTimeout(connect, 2000);
        }
      };
      ws.onmessage = async (event) => {
        try {
          const data = JSON.parse(event.data) as {
            type: string;
            peers?: PeerInfo[];
            segment?: CallTranscriptSegment;
            audio?: { base64Wav: string; mimeType: string } | null;
            fromClientId?: string;
            sdp?: RTCSessionDescriptionInit;
            candidate?: RTCIceCandidateInit;
          };

          if (data.type === 'room:presence' && Array.isArray(data.peers)) {
            setPeersCount(Math.max(1, data.peers.length));
            const remoteIds = new Set(
              data.peers
                .map((p) => p.clientId)
                .filter((id): id is string => Boolean(id && id !== clientIdRef.current))
            );
            for (const existingId of Array.from(rtcPeersRef.current.keys())) {
              if (!remoteIds.has(existingId)) {
                closePeerConnectionRef.current(existingId);
              }
            }
            for (const peerId of remoteIds) {
              if (!rtcPeersRef.current.has(peerId) && clientIdRef.current < peerId) {
                void sendRtcOfferToPeerRef.current(peerId);
              }
            }
          } else if (data.type === 'rtc:offer' && data.fromClientId && data.sdp) {
            const pc = createPeerConnectionRef.current(data.fromClientId);
            if (pc && wsRef.current?.readyState === WebSocket.OPEN) {
              await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              wsRef.current.send(
                JSON.stringify({
                  type: 'rtc:answer',
                  targetClientId: data.fromClientId,
                  sdp: pc.localDescription,
                })
              );
            }
          } else if (data.type === 'rtc:answer' && data.fromClientId && data.sdp) {
            const pc = rtcPeersRef.current.get(data.fromClientId);
            if (pc && pc.signalingState !== 'stable') {
              await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
            }
          } else if (data.type === 'rtc:ice-candidate' && data.fromClientId && data.candidate) {
            const pc = rtcPeersRef.current.get(data.fromClientId);
            if (pc) {
              await pc.addIceCandidate(new RTCIceCandidate(data.candidate)).catch(() => {});
            }
          } else if (data.type === 'transcript:segment' && data.segment) {
            const incoming = data.segment;
            setTranscripts((prev) =>
              prev.some((t) => t.id === incoming.id) ? prev : [...prev, incoming]
            );
            if (data.audio?.base64Wav) {
              cacheSegmentAudioRef.current(incoming.id, data.audio);
              if (shouldPlayForSpeakerRoleRef.current(incoming.speaker_role)) {
                void playWavBase64Ref.current(data.audio.base64Wav, data.audio.mimeType);
              }
            }
          } else if (data.type === 'call:ended') {
            await stopLiveVoiceRef.current(false);
            stopAllAudioPlaybackRef.current();
            const recording = await finalizeCallRecordingBlobRef.current();
            if (recording) {
              const recRes = await apiFetch(`/api/calls/${call.id}/recording?party=${role}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  party: role,
                  audio_base64: recording.base64,
                  mime_type: recording.mimeType,
                  duration_seconds: elapsedSecondsRef.current,
                }),
              }).catch(() => null);
              if (recRes && recRes.ok) {
                const recData = await recRes.json().catch(() => null);
                if (recData?.recording_url) {
                  await saveCallRecordingMetaFs(
                    effectiveWorkspaceId,
                    user,
                    effectiveActor,
                    call.id,
                    role,
                    recData.recording_url,
                    recData.recording_duration_seconds ?? elapsedSecondsRef.current
                  ).catch(() => {});
                }
              }
            }
            onCallEndedRef.current(call.id);
          }
        } catch {
          // ignore malformed messages
        }
      };
    };

    connect();
    return () => {
      closedByUser = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
      wsRef.current = null;
      for (const peerId of Array.from(rtcPeersRef.current.keys())) {
        closePeerConnectionRef.current(peerId);
      }
      void stopLiveVoiceRef.current(false);
      stopAllAudioPlaybackRef.current();
      if (outputAudioCtxRef.current && outputAudioCtxRef.current.state !== 'closed') {
        void outputAudioCtxRef.current.close().catch(() => {});
      }
      if (recAudioCtxRef.current && recAudioCtxRef.current.state !== 'closed') {
        void recAudioCtxRef.current.close().catch(() => {});
      }
    };
  }, [call.id, call.room_code, role]);

  const speakingLang: SupportedLanguage =
    activeSpeakerRole === 'caller' ? call.source_language : call.target_language;
  const listeningLang: SupportedLanguage =
    activeSpeakerRole === 'caller' ? call.target_language : call.source_language;

  async function startLiveVoice() {
    if (isStartingLiveRef.current || isLiveActiveRef.current) return;
    isStartingLiveRef.current = true;

    if (mutedRef.current) {
      setMuted(false);
      mutedRef.current = false;
    }

    await stopLiveVoice(false);
    setErrorMsg('');
    void ensureOutputAudioCtx();

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Microphone API unavailable in this browser context (requires HTTPS).');
      }

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
      } catch (constraintErr) {
        const cName = constraintErr instanceof Error ? constraintErr.name : '';
        if (cName === 'OverconstrainedError' || cName === 'NotSupportedError') {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } else {
          throw constraintErr;
        }
      }
      micStreamRef.current = stream;

      for (const track of stream.getAudioTracks()) {
        track.onended = () => {
          if (isLiveActiveRef.current) {
            void stopLiveVoiceRef.current(heardSpeechRef.current);
          }
        };
      }

      // Feed mic into full-call recording & active WebRTC peer connections
      connectStreamToCallRecorder(stream);
      for (const [peerId, pc] of rtcPeersRef.current.entries()) {
        const senders = pc.getSenders();
        let added = false;
        for (const track of stream.getAudioTracks()) {
          if (!senders.some((s) => s.track?.kind === 'audio')) {
            pc.addTrack(track, stream);
            added = true;
          }
        }
        if (added) {
          void sendRtcOfferToPeer(peerId);
        }
      }

      if (typeof MediaRecorder === 'undefined') {
        throw new Error('Audio recording is not supported in this browser.');
      }

      isLiveActiveRef.current = true;
      setIsLiveActive(true);
      startRecorderSegment();

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

      if (AudioCtx) {
        const inputCtx = new AudioCtx();
        if (inputCtx.state === 'suspended') {
          void inputCtx.resume().catch(() => {});
        }
        inputAudioCtxRef.current = inputCtx;

        const source = inputCtx.createMediaStreamSource(stream);
        const analyser = inputCtx.createAnalyser();
        analyser.fftSize = 1024;
        source.connect(analyser);
        micSourceNodeRef.current = source;
        analyserRef.current = analyser;

        const timeBuf = new Float32Array(analyser.fftSize);
        vadIntervalRef.current = window.setInterval(() => {
          if (!isLiveActiveRef.current || !analyserRef.current) return;
          const now = Date.now();

          if (mutedRef.current || now < playbackSuppressUntilRef.current) {
            setLiveLevel(0);
            if (!heardSpeechRef.current && now - segmentStartMsRef.current >= 5000) {
              void flushRecorderSegment(false);
            }
            return;
          }

          if (inputAudioCtxRef.current?.state === 'suspended') {
            void inputAudioCtxRef.current.resume().catch(() => {});
          }

          analyserRef.current.getFloatTimeDomainData(timeBuf);
          let sumSq = 0;
          for (let i = 0; i < timeBuf.length; i++) {
            sumSq += timeBuf[i] * timeBuf[i];
          }
          const rms = Math.sqrt(sumSq / timeBuf.length);
          setLiveLevel(Math.min(1, rms * 16));

          if (rms >= VAD_SPEECH_RMS) {
            if (!heardSpeechRef.current) {
              heardSpeechRef.current = true;
              setIsCapturingSpeech(true);
            }
            silenceMsRef.current = 0;
            if (now - segmentStartMsRef.current >= VAD_MAX_UTTERANCE_MS) {
              void flushRecorderSegment(true);
            }
          } else if (heardSpeechRef.current) {
            silenceMsRef.current += 80;
            if (silenceMsRef.current >= VAD_SILENCE_MS) {
              void flushRecorderSegment(true);
            }
          } else if (now - segmentStartMsRef.current >= 15000) {
            void flushRecorderSegment(false);
          }
        }, 80);
      }
    } catch (err) {
      await stopLiveVoice(false);
      const errName = err instanceof Error ? err.name : '';
      const errMessage = err instanceof Error ? err.message : 'Unknown microphone error';
      if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
        setErrorMsg(
          `Mic blocked in this preview frame (${errName}). Open the app in its own tab or type below.`
        );
      } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
        setErrorMsg('No microphone device found on this device. Connect a mic or type below.');
      } else if (errName === 'NotReadableError' || errName === 'TrackStartError') {
        setErrorMsg('Microphone is busy in another tab or app. Close it and tap Live Voice again.');
      } else {
        setErrorMsg(`Microphone error (${errName || 'Error'}): ${errMessage}. You can type below.`);
      }
    } finally {
      isStartingLiveRef.current = false;
    }
  }

  // Auto-activate Live Voice whenever a call starts, and ensure it turns off on unmount/end
  useEffect(() => {
    if (autoStartedCallIdRef.current === call.id) return;
    const timer = window.setTimeout(() => {
      autoStartedCallIdRef.current = call.id;
      void startLiveVoice();
    }, 120);
    return () => {
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call.id]);

  function handleSelectSpeakerRole(nextRole: 'caller' | 'participant') {
    if (nextRole === activeSpeakerRole) return;
    if (isLiveActiveRef.current) {
      void flushRecorderSegment(heardSpeechRef.current, activeSpeakerRole);
    }
    setActiveSpeakerRole(nextRole);
    activeSpeakerRoleRef.current = nextRole;
  }

  function handleToggleCallRecordingPause() {
    const rec = callRecorderRef.current;
    if (!rec) return;
    try {
      if (rec.state === 'recording') {
        rec.pause();
        setRecordingPaused(true);
      } else if (rec.state === 'paused') {
        rec.resume();
        setRecordingPaused(false);
      }
    } catch {
      // ignore unsupported pause
    }
  }

  function replaySegmentAudio(segmentId: string) {
    const cached = audioCacheRef.current[segmentId];
    if (!cached?.base64Wav) return;
    void ensureOutputAudioCtx().then(() => {
      void playWavBase64(cached.base64Wav, cached.mimeType, true);
    });
  }

  async function handleTextSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = draftText.trim();
    if (!trimmed || ending) return;
    setDraftText('');
    void ensureOutputAudioCtx();
    turnQueuePromiseRef.current = turnQueuePromiseRef.current.then(() =>
      submitTurn({ text: trimmed })
    );
    await turnQueuePromiseRef.current;
  }

  async function handleEndCall() {
    if (ending) return;
    setEnding(true);
    try {
      const hadPendingSpeech = heardSpeechRef.current || isCapturingSpeech;
      await stopLiveVoice(hadPendingSpeech);
      stopAllAudioPlayback();
      await activeFlushPromiseRef.current;
      await turnQueuePromiseRef.current;

      // Save full call recording if audio was captured (for both caller and participant)
      const recording = await finalizeCallRecordingBlob();
      if (recording) {
        const recRes = await apiFetch(`/api/calls/${call.id}/recording?party=${role}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            party: role,
            audio_base64: recording.base64,
            mime_type: recording.mimeType,
            duration_seconds: elapsedSecondsRef.current,
          }),
        }).catch(() => null);
        if (recRes && recRes.ok) {
          const recData = await recRes.json().catch(() => null);
          if (recData?.recording_url) {
            await saveCallRecordingMetaFs(
              effectiveWorkspaceId,
              user,
              effectiveActor,
              call.id,
              role,
              recData.recording_url,
              recData.recording_duration_seconds ?? elapsedSecondsRef.current
            ).catch(() => {});
          }
        }
      }

      await endCallFs(effectiveWorkspaceId, effectiveActor, call, elapsedSecondsRef.current);
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'call:ended',
            payload: { call_id: call.id, duration_seconds: elapsedSecondsRef.current },
          })
        );
      }
      onCallEnded(call.id);
    } catch {
      setEnding(false);
    }
  }

  function handleToggleSpeaker() {
    const next = !speakerOn;
    setSpeakerOn(next);
    speakerOnRef.current = next;
    for (const audioEl of remoteAudioElsRef.current.values()) {
      audioEl.muted = !next;
    }
    if (next) {
      void ensureOutputAudioCtx();
    } else {
      stopAllAudioPlayback();
    }
  }

  function handleCopyInvite() {
    const inviteUrl = `${window.location.origin}/?room=${call.room_code}`;
    navigator.clipboard.writeText(inviteUrl).then(() => {
      setCopiedInvite(true);
      window.setTimeout(() => setCopiedInvite(false), 2000);
    });
  }

  const partnerDisplayName =
    role === 'participant' ? call.caller_name || call.contact_name : call.contact_name;
  const partnerShortName = partnerDisplayName.split(' ')[0] || partnerDisplayName;
  const phrases = QUICK_PHRASES[speakingLang] || QUICK_PHRASES.en;

  return (
    <div className="max-w-2xl mx-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs flex flex-col h-full min-h-0">
      {/* Top Bar */}
      <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between shrink-0">
        <button
          type="button"
          onClick={handleEndCall}
          disabled={ending}
          aria-label="End call and return"
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>

        <div className="text-center min-w-0">
          <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
            In Call · {partnerDisplayName}
          </p>
          <p className="text-xs font-mono tabular-nums text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1.5">
            {wsConnected && (
              <span className="w-2 h-2 rounded-full bg-emerald-600" aria-hidden="true" />
            )}
            {formatDuration(elapsedSeconds)} · Room {call.room_code} · {peersCount}{' '}
            {peersCount === 1 ? 'device' : 'devices'}
            {isRecordingCall && (
              <span
                className={`ml-1 px-1.5 py-0.5 rounded text-[9px] font-sans font-bold uppercase ${
                  recordingPaused
                    ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
                    : 'bg-red-100 text-red-700 dark:bg-red-950/70 dark:text-red-300'
                }`}
              >
                {recordingPaused ? 'PAUSED' : 'REC'}
              </span>
            )}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowInfo((s) => !s)}
          aria-expanded={showInfo}
          aria-label="Room details and invite link"
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <Info className="w-5 h-5" />
        </button>
      </div>

      {/* Topic Bar (if set) */}
      {call.topic && !showInfo && (
        <div className="px-4 py-1.5 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-100 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400 truncate shrink-0">
          Topic: <span className="font-medium text-slate-800 dark:text-slate-200">{call.topic}</span>
        </div>
      )}

      {/* Room Invite, WebRTC P2P Status & Recording Drawer */}
      {showInfo && (
        <div className="px-4 py-3 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 space-y-2.5 text-xs shrink-0">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="font-semibold text-slate-800 dark:text-slate-100">
                Room {call.room_code} · {peersCount} connected
              </p>
              <p className="text-slate-500 dark:text-slate-400">
                {getLanguageLabel(call.source_language)} ↔ {getLanguageLabel(call.target_language)}
              </p>
            </div>
            <button
              type="button"
              onClick={handleCopyInvite}
              className="min-h-[38px] px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5"
            >
              {copiedInvite ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              {copiedInvite ? 'Copied' : 'Copy Invite'}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-700">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300">
              <Wifi
                className={`w-3.5 h-3.5 ${
                  rtcStatus === 'connected'
                    ? 'text-emerald-600'
                    : rtcStatus === 'connecting'
                      ? 'text-amber-500'
                      : 'text-slate-400'
                }`}
              />
              {rtcMode === 'livekit+webrtc' ? 'LiveKit + WebRTC Audio' : 'WebRTC P2P Audio'}:{' '}
              <strong className="text-slate-800 dark:text-slate-100">
                {rtcStatus === 'connected'
                  ? 'Connected'
                  : rtcStatus === 'connecting'
                    ? 'Negotiating'
                    : 'Waiting for peer'}
              </strong>
            </span>

            {isRecordingCall && (
              <button
                type="button"
                onClick={handleToggleCallRecordingPause}
                className="min-h-[30px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1"
              >
                {recordingPaused ? (
                  <>
                    <Play className="w-3 h-3" /> Resume Rec
                  </>
                ) : (
                  <>
                    <Pause className="w-3 h-3" /> Pause Rec
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Color-Coded Live Translation Bubbles */}
      <div
        aria-live="polite"
        aria-label="Live translated conversation"
        className="flex-1 min-h-0 touch-scroll p-4 space-y-3 bg-[#F8FAFC] dark:bg-slate-950"
      >
        {transcripts.length === 0 && !isCapturingSpeech && !isProcessingTurn ? (
          <div className="h-full flex flex-col items-center justify-center text-center py-8 px-4">
            <div className="w-12 h-12 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-400 flex items-center justify-center mb-3">
              <Radio className="w-6 h-6" />
            </div>
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
              {isLiveActive ? 'Live Voice active — speak naturally' : 'Real-time voice translation ready'}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-xs leading-relaxed">
              Speak naturally in {autoDetect ? 'any supported language' : getLanguageLabel(speakingLang)}. Pause briefly after a sentence or tap{' '}
              <span className="font-semibold text-slate-700 dark:text-slate-300">Translate</span> to hear{' '}
              {getLanguageLabel(listeningLang)}.
            </p>
          </div>
        ) : (
          <>
            {transcripts.map((seg) => {
              const isCaller = seg.speaker_role === 'caller';
              const hasAudio = Boolean(cachedAudioIds[seg.id]);
              return (
                <div key={seg.id} className="space-y-2">
                  {/* Original Utterance Bubble */}
                  <div
                    className={`rounded-2xl p-3.5 border flex items-start gap-3 ${
                      isCaller
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-100 dark:border-emerald-900/60 text-slate-900 dark:text-slate-100'
                        : 'bg-violet-50 dark:bg-violet-950/40 border-violet-100 dark:border-violet-900/60 text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    <Volume2
                      className={`w-4 h-4 mt-0.5 shrink-0 ${
                        isCaller
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-violet-700 dark:text-violet-400'
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium leading-relaxed text-slate-900 dark:text-slate-100">
                        {seg.transcript_text}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                        ({isCaller ? 'You' : partnerShortName} – {getLanguageLabel(seg.source_language)}
                        {seg.detected_language ? ' · Auto-detected' : ''})
                      </p>
                    </div>
                  </div>

                  {/* Translated Bubble with 1-tap Audio Replay */}
                  {!showOriginalOnly && (
                    <div
                      className={`rounded-2xl p-3.5 border flex items-start justify-between gap-3 ${
                        isCaller
                          ? 'bg-sky-50 dark:bg-sky-950/40 border-sky-100 dark:border-sky-900/60 text-slate-900 dark:text-slate-100'
                          : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-100 dark:border-emerald-900/60 text-slate-900 dark:text-slate-100'
                      }`}
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <Languages
                          className={`w-4 h-4 mt-0.5 shrink-0 ${
                            isCaller
                              ? 'text-sky-700 dark:text-sky-400'
                              : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        />
                        <div className="min-w-0">
                          <p className="text-sm font-medium leading-relaxed text-slate-900 dark:text-slate-100">
                            {seg.translated_text}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                            (To {isCaller ? partnerShortName : 'You'} –{' '}
                            {getLanguageLabel(seg.target_language)})
                          </p>
                        </div>
                      </div>

                      {hasAudio && (
                        <button
                          type="button"
                          onClick={() => replaySegmentAudio(seg.id)}
                          aria-label="Replay translated voice"
                          className="min-h-[34px] min-w-[34px] rounded-xl bg-white/80 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 flex items-center justify-center text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-700 shrink-0"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {/* Live Speech Capture / Translation Indicator */}
            {(isCapturingSpeech || isProcessingTurn) && (
              <div className="rounded-2xl p-3.5 border border-dashed border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 flex items-center gap-3">
                <Loader2 className="w-4 h-4 shrink-0 text-emerald-700 dark:text-emerald-400 animate-spin" />
                <p className="text-xs font-medium text-emerald-900 dark:text-emerald-200">
                  {isCapturingSpeech
                    ? `Hearing ${autoDetect ? 'spoken' : getLanguageLabel(speakingLang)} voice...`
                    : `Translating & speaking in ${getLanguageLabel(listeningLang)}...`}
                </p>
              </div>
            )}
          </>
        )}
        <div ref={transcriptEndRef} />
      </div>

      {/* Turn Input Bar */}
      <div className="p-3.5 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 space-y-2 shrink-0">
        <div className="flex items-center gap-1.5">
          <div
            role="tablist"
            aria-label="Active speaker"
            className="flex-1 grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeSpeakerRole === 'caller'}
              onClick={() => handleSelectSpeakerRole('caller')}
              className={`min-h-[36px] px-2 text-xs font-semibold rounded-lg truncate ${
                activeSpeakerRole === 'caller'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {role === 'caller' ? 'You speak' : 'Buyer speaks'} {getLanguageLabel(call.source_language)}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeSpeakerRole === 'participant'}
              onClick={() => handleSelectSpeakerRole('participant')}
              className={`min-h-[36px] px-2 text-xs font-semibold rounded-lg truncate ${
                activeSpeakerRole === 'participant'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {role === 'participant' ? 'You speak' : `${partnerShortName} speaks`}{' '}
              {getLanguageLabel(call.target_language)}
            </button>
          </div>

          {role === 'caller' && (
            <button
              type="button"
              aria-pressed={autoDetect}
              onClick={() => setAutoDetect((a) => !a)}
              title="Automatically detect spoken language (English, Tamil, Hindi)"
              className={`min-h-[42px] px-2.5 rounded-xl border text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 transition-colors ${
                autoDetect
                  ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-400 dark:border-emerald-700 text-emerald-800 dark:text-emerald-300'
                  : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Auto
            </button>
          )}
        </div>

        {/* Live Voice Status Banner */}
        {isLiveActive && (
          <div className="rounded-xl px-3 py-2 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  muted
                    ? 'bg-amber-500'
                    : isCapturingSpeech
                      ? 'bg-emerald-600 animate-ping'
                      : 'bg-emerald-600 animate-pulse'
                }`}
              />
              <span className="text-xs font-medium text-emerald-900 dark:text-emerald-200 truncate">
                {muted
                  ? 'Mic muted — tap Unmute to continue speaking'
                  : isCapturingSpeech
                    ? 'Hearing speech — pause 1s or tap Translate'
                    : `Mic active — speak now (${
                        autoDetect ? 'Auto-detect' : getLanguageLabel(speakingLang)
                      } → ${getLanguageLabel(listeningLang)})`}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => flushRecorderSegment(true)}
                className="px-2.5 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-semibold"
              >
                Translate
              </button>
              <div className="flex items-center gap-1" aria-hidden="true">
                {[0.06, 0.2, 0.45].map((threshold, idx) => (
                  <span
                    key={idx}
                    className={`w-1 rounded-full transition-all ${
                      !muted && liveLevel >= threshold
                        ? 'h-4 bg-emerald-600'
                        : 'h-1.5 bg-emerald-200 dark:bg-emerald-800'
                    }`}
                  />
                ))}
              </div>
            </div>
          </div>
        )}

        {/* 1-Tap Quick Business Phrases */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {phrases.map((phrase) => (
            <button
              key={phrase}
              type="button"
              disabled={ending}
              onClick={() => setDraftText(phrase)}
              className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-300 whitespace-nowrap shrink-0 transition-colors"
            >
              {phrase}
            </button>
          ))}
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-xl px-3 py-2 space-y-1"
          >
            <p>{errorMsg}</p>
            {errorMsg.includes('NotAllowedError') || errorMsg.includes('PermissionDeniedError') ? (
              <a
                href={window.location.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block font-semibold underline text-red-800 dark:text-red-200"
              >
                Open app in a new tab to grant mic access
              </a>
            ) : null}
          </div>
        )}

        <form onSubmit={handleTextSubmit} className="flex items-center gap-2">
          {!isLiveActive ? (
            <button
              type="button"
              onClick={() => void startLiveVoice()}
              disabled={ending}
              aria-label="Start real-time voice translation"
              className="min-h-[44px] px-3 rounded-xl bg-gradient-to-r from-[#10B981] to-[#0D9488] text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 disabled:opacity-50 shadow-xs whitespace-nowrap"
            >
              <Mic className="w-4 h-4" />
              Live Voice
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void stopLiveVoice(true)}
              aria-label="Stop microphone and translate"
              className="min-h-[44px] px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop Mic
            </button>
          )}

          <input
            type="text"
            aria-label="Type message to translate"
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            disabled={ending}
            placeholder={
              autoDetect
                ? 'Or type in English, Tamil, or Hindi...'
                : `Or type in ${getLanguageLabel(speakingLang)}...`
            }
            className="flex-1 min-w-0 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 text-sm text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-900 focus:outline-none focus:border-emerald-600"
          />

          <button
            type="submit"
            disabled={!draftText.trim() || ending}
            aria-label="Send message"
            className="min-h-[44px] min-w-[44px] rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-40 flex items-center justify-center text-slate-800 dark:text-slate-200 shrink-0"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>

        {/* Bottom 4-Action Call Bar: Mute, Speaker, Red End, Transcript */}
        <div className="grid grid-cols-4 gap-2 pt-0.5">
          <button
            type="button"
            aria-pressed={muted}
            onClick={() => setMuted((m) => !m)}
            className="flex flex-col items-center justify-center gap-1 py-1 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <span
              className={`w-10 h-10 rounded-full flex items-center justify-center ${
                muted
                  ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
              }`}
            >
              {muted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </span>
            <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
              {muted ? 'Unmute' : 'Mute'}
            </span>
          </button>

          <button
            type="button"
            aria-pressed={speakerOn}
            onClick={handleToggleSpeaker}
            className="flex flex-col items-center justify-center gap-1 py-1 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <span
              className={`w-10 h-10 rounded-full flex items-center justify-center ${
                speakerOn
                  ? 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                  : 'bg-slate-200 dark:bg-slate-700 text-slate-500 dark:text-slate-400'
              }`}
            >
              {speakerOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </span>
            <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">Speaker</span>
          </button>

          <button
            type="button"
            onClick={handleEndCall}
            disabled={ending}
            className="flex flex-col items-center justify-center gap-1 py-1 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60"
          >
            <span className="w-10 h-10 rounded-full bg-red-600 hover:bg-red-700 text-white flex items-center justify-center shadow-sm">
              {ending ? <Loader2 className="w-4 h-4 animate-spin" /> : <PhoneOff className="w-4 h-4" />}
            </span>
            <span className="text-[11px] font-semibold text-red-600 dark:text-red-400">
              {ending ? 'Saving...' : 'End'}
            </span>
          </button>

          <button
            type="button"
            aria-pressed={showOriginalOnly}
            onClick={() => setShowOriginalOnly((o) => !o)}
            className="flex flex-col items-center justify-center gap-1 py-1 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <span
              className={`w-10 h-10 rounded-full flex items-center justify-center ${
                showOriginalOnly
                  ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
              }`}
            >
              <FileText className="w-4 h-4" />
            </span>
            <span className="text-[11px] font-medium text-slate-600 dark:text-slate-400">Transcript</span>
          </button>
        </div>
      </div>
    </div>
  );
}
