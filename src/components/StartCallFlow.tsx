import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  CalendarClock,
  Check,
  Languages,
  Mic,
  Phone,
  PhoneOff,
  Plus,
  ShieldCheck,
  Sparkles,
  Square,
  UserPlus,
} from 'lucide-react';
import type { Contact, Project, SupportedLanguage } from '../types';
import { LANGUAGES, getLanguageLabel } from '../lib/format';
import { apiFetch } from '../lib/api';

interface StartCallFlowProps {
  contacts: Contact[];
  projects: Project[];
  defaultLanguage: SupportedLanguage;
  defaultConsent?: boolean;
  initialContact?: Contact | null;
  initialStep?: 'voice' | 'confirm';
  onCancel: () => void;
  onConnectedCall: (payload: {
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
  }) => Promise<void>;
  onJoinRoom: (roomCode: string) => Promise<void>;
}

const CONTACT_TINTS = [
  'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300',
  'bg-violet-50 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300',
  'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300',
  'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
];

const QUICK_TOPICS = [
  'Price quote & availability',
  'Place a new order',
  'Delivery date follow-up',
];

function defaultScheduleDateTimeLocal(): string {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}`;
}

export function StartCallFlow({
  contacts,
  projects,
  defaultLanguage,
  defaultConsent = true,
  initialContact,
  onCancel,
  onConnectedCall,
  onJoinRoom,
}: StartCallFlowProps) {
  const [mode, setMode] = useState<'call' | 'join'>('call');
  const [phase, setPhase] = useState<'setup' | 'connecting'>('setup');

  const [selectedContactId, setSelectedContactId] = useState<string>(
    initialContact?.id ?? contacts[0]?.id ?? ''
  );
  const [isCustomContact, setIsCustomContact] = useState<boolean>(
    !initialContact && contacts.length === 0
  );
  const [contactName, setContactName] = useState<string>(
    initialContact?.name ?? contacts[0]?.name ?? ''
  );
  const [contactPhone, setContactPhone] = useState<string>(
    initialContact?.phone_number ?? contacts[0]?.phone_number ?? ''
  );
  const [contactBusiness, setContactBusiness] = useState<string>(
    initialContact?.business_name ?? contacts[0]?.business_name ?? ''
  );

  const [sourceLang, setSourceLang] = useState<SupportedLanguage>(defaultLanguage);
  const [targetLang, setTargetLang] = useState<SupportedLanguage>(
    initialContact?.preferred_language ??
      contacts[0]?.preferred_language ??
      (defaultLanguage === 'hi' ? 'ta' : 'hi')
  );
  const [autoDetectLanguage, setAutoDetectLanguage] = useState<boolean>(false);
  const [topic, setTopic] = useState<string>('');
  const [projectId, setProjectId] = useState<string>('');
  const [consent, setConsent] = useState<boolean>(defaultConsent);
  const [showMoreOptions, setShowMoreOptions] = useState<boolean>(false);

  // Scheduling state
  const [scheduleEnabled, setScheduleEnabled] = useState<boolean>(false);
  const [scheduledLocal, setScheduledLocal] = useState<string>(defaultScheduleDateTimeLocal);
  const [reminderMinutes, setReminderMinutes] = useState<number>(15);

  // Voice helper
  const [isListening, setIsListening] = useState<boolean>(false);
  const [isParsingVoice, setIsParsingVoice] = useState<boolean>(false);

  // Join by room code
  const [roomCode, setRoomCode] = useState<string>('');
  const [joining, setJoining] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [failedAvatars, setFailedAvatars] = useState<Record<string, boolean>>({});

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const cancelledConnectRef = useRef<boolean>(false);
  const connectTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      cancelledConnectRef.current = true;
      if (connectTimerRef.current) window.clearTimeout(connectTimerRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  function selectSavedContact(contact: Contact) {
    setIsCustomContact(false);
    setSelectedContactId(contact.id);
    setContactName(contact.name);
    setContactPhone(contact.phone_number);
    setContactBusiness(contact.business_name);
    setTargetLang(contact.preferred_language);
    setError('');
  }

  function switchToCustomContact() {
    setIsCustomContact(true);
    setSelectedContactId('');
    setContactName('');
    setContactPhone('');
    setContactBusiness('');
    setError('');
  }

  async function toggleVoiceFill() {
    if (isListening) {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      setIsListening(false);
      return;
    }

    setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';
      const recorder = new MediaRecorder(stream, { mimeType });
      chunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: mimeType });
        if (blob.size < 400) return;
        const reader = new FileReader();
        reader.onloadend = async () => {
          const result = typeof reader.result === 'string' ? reader.result : '';
          const base64 = result.split(',')[1] ?? '';
          if (!base64) return;
          setIsParsingVoice(true);
          try {
            const res = await apiFetch('/api/ai/parse-call-intent', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                audio_base64: base64,
                audio_mime_type: mimeType.split(';')[0],
                source_language: autoDetectLanguage ? 'auto' : sourceLang,
                contacts,
              }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Could not understand speech.');
            if (data.matched_contact_id) {
              const matched = contacts.find((c) => c.id === data.matched_contact_id);
              if (matched) selectSavedContact(matched);
            } else if (data.contact_name) {
              setIsCustomContact(true);
              setSelectedContactId('');
              setContactName(data.contact_name);
            }
            if (data.topic) setTopic(data.topic);
            if (autoDetectLanguage) {
              if (data.target_language) setTargetLang(data.target_language);
              if (data.detected_source_language) setSourceLang(data.detected_source_language);
            }
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Voice fill failed.');
          } finally {
            setIsParsingVoice(false);
          }
        };
        reader.readAsDataURL(blob);
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsListening(true);
    } catch {
      setError('Microphone permission unavailable. Select a contact and tap Call Now below.');
    }
  }

  async function handleStartCallSubmit(e: FormEvent) {
    e.preventDefault();
    if (!contactName.trim()) {
      setError('Please pick a contact or enter who you want to call.');
      return;
    }
    setError('');

    if (scheduleEnabled) {
      const parsed = new Date(scheduledLocal);
      if (Number.isNaN(parsed.getTime())) {
        setError('Please pick a valid schedule date and time.');
        return;
      }
      try {
        await onConnectedCall({
          contact_id: selectedContactId || null,
          contact_name: contactName.trim(),
          contact_phone: contactPhone.trim(),
          contact_business: contactBusiness.trim(),
          source_language: sourceLang,
          target_language: targetLang,
          auto_detect_language: autoDetectLanguage,
          consent_transcription: consent,
          project_id: projectId || null,
          topic: topic.trim() || undefined,
          scheduled_at: parsed.toISOString(),
          reminder_minutes: reminderMinutes,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to schedule call.');
      }
      return;
    }

    cancelledConnectRef.current = false;
    setPhase('connecting');

    connectTimerRef.current = window.setTimeout(async () => {
      if (cancelledConnectRef.current) return;
      try {
        await onConnectedCall({
          contact_id: selectedContactId || null,
          contact_name: contactName.trim(),
          contact_phone: contactPhone.trim(),
          contact_business: contactBusiness.trim(),
          source_language: sourceLang,
          target_language: targetLang,
          auto_detect_language: autoDetectLanguage,
          consent_transcription: consent,
          project_id: projectId || null,
          topic: topic.trim() || undefined,
        });
      } catch (err) {
        if (!cancelledConnectRef.current) {
          setPhase('setup');
          setError(err instanceof Error ? err.message : 'Failed to start call.');
        }
      }
    }, 850);
  }

  async function handleJoinSubmit(e: FormEvent) {
    e.preventDefault();
    if (!roomCode.trim()) {
      setError('Enter the Room Code shared with you (e.g., VV-4821).');
      return;
    }
    setError('');
    setJoining(true);
    try {
      await onJoinRoom(roomCode.trim().toUpperCase());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Room not found.');
      setJoining(false);
    }
  }

  if (phase === 'connecting') {
    const initial = (contactName[0] || 'C').toUpperCase();
    return (
      <div className="max-w-2xl mx-auto rounded-2xl bg-gradient-to-b from-[#0F172A] to-[#1E293B] text-white px-6 py-8 min-h-[420px] flex flex-col items-center justify-between shadow-sm">
        <div className="text-center space-y-4 pt-2">
          <p className="text-sm font-medium text-slate-300">Calling...</p>
          <div className="w-20 h-20 rounded-full bg-slate-700/80 border border-slate-600 flex items-center justify-center text-2xl font-bold mx-auto">
            {initial}
          </div>
          <div>
            <h2 className="text-xl font-semibold text-white">{contactName}</h2>
            {contactPhone && (
              <p className="text-xs font-mono text-slate-300 mt-1">{contactPhone}</p>
            )}
            {topic.trim() && (
              <p className="text-xs text-emerald-300 mt-2 px-3 py-1 rounded-lg bg-white/10 inline-block">
                {topic.trim()}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-col items-center gap-3 my-6">
          <div className="flex items-center gap-1.5 h-10" aria-hidden="true">
            {[16, 28, 38, 24, 34, 42, 26, 18].map((h, i) => (
              <span
                key={i}
                style={{ height: `${h}px` }}
                className="w-1.5 rounded-full bg-emerald-400 animate-pulse"
              />
            ))}
          </div>
          <p className="text-xs text-slate-300">Connecting WebRTC audio &amp; live translator...</p>
        </div>

        <div className="w-full space-y-5">
          <div className="bg-white/10 border border-white/10 rounded-2xl p-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="w-8 h-8 rounded-lg bg-emerald-500/20 text-emerald-300 font-semibold text-xs flex items-center justify-center shrink-0">
                {sourceLang.toUpperCase()}
              </span>
              <div className="min-w-0">
                <p className="text-[11px] text-slate-400">You speak</p>
                <p className="text-sm font-semibold truncate">{getLanguageLabel(sourceLang)}</p>
              </div>
            </div>

            <ArrowLeftRight className="w-4 h-4 text-emerald-400 shrink-0" />

            <div className="flex items-center gap-2.5 min-w-0 text-right">
              <div className="min-w-0">
                <p className="text-[11px] text-slate-400">They hear</p>
                <p className="text-sm font-semibold truncate">{getLanguageLabel(targetLang)}</p>
              </div>
              <span className="w-8 h-8 rounded-lg bg-violet-500/20 text-violet-300 font-semibold text-xs flex items-center justify-center shrink-0">
                {targetLang.toUpperCase()}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              cancelledConnectRef.current = true;
              if (connectTimerRef.current) window.clearTimeout(connectTimerRef.current);
              setPhase('setup');
            }}
            className="w-full h-12 rounded-2xl bg-white text-slate-900 font-semibold text-sm inline-flex items-center justify-center gap-2 hover:bg-slate-100 transition-colors"
          >
            <PhoneOff className="w-4 h-4 text-red-600" />
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-4">
      <button
        type="button"
        onClick={onCancel}
        className="min-h-[44px] inline-flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-200"
      >
        <ArrowLeft className="w-4 h-4" />
        Start a Business Call
      </button>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
        <div className="px-5 pt-4">
          <div
            role="tablist"
            aria-label="Call setup mode"
            className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-2xl"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'call'}
              onClick={() => {
                setMode('call');
                setError('');
              }}
              className={`min-h-[42px] rounded-xl text-xs font-semibold transition-colors ${
                mode === 'call'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Make a Call
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'join'}
              onClick={() => {
                setMode('join');
                setError('');
              }}
              className={`min-h-[42px] rounded-xl text-xs font-semibold transition-colors ${
                mode === 'join'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Join with Code
            </button>
          </div>
        </div>

        {mode === 'join' ? (
          <form onSubmit={handleJoinSubmit} className="p-5 space-y-4">
            <div className="bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-2xl p-4 space-y-2">
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Join someone else&apos;s call
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Enter the room code shared by your contact to connect WebRTC peer-to-peer audio and speak in your own language.
              </p>
            </div>

            <div>
              <label htmlFor="join-room-code" className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Room Code
              </label>
              <input
                id="join-room-code"
                type="text"
                required
                value={roomCode}
                onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
                placeholder="e.g. VV-4821"
                className="w-full min-h-[48px] rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-4 text-base font-mono uppercase text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-600"
              />
            </div>

            {error && (
              <p role="alert" className="text-xs text-red-700 bg-red-50 dark:bg-red-950/50 dark:text-red-300 border border-red-200 dark:border-red-900 rounded-xl px-3 py-2">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={joining}
              className="w-full h-12 rounded-2xl bg-gradient-to-r from-[#10B981] to-[#0D9488] text-white font-semibold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              <Phone className="w-4 h-4" />
              {joining ? 'Joining...' : 'Join Call Now'}
            </button>
          </form>
        ) : (
          <form onSubmit={handleStartCallSubmit} className="p-5 space-y-5">
            {/* 1. Optional Voice Quick-Fill */}
            <button
              type="button"
              onClick={toggleVoiceFill}
              disabled={isParsingVoice}
              className={`w-full min-h-[52px] rounded-2xl border px-4 py-2.5 flex items-center justify-between gap-3 text-left transition-colors ${
                isListening
                  ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-900 dark:text-red-200'
                  : 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900 text-emerald-950 dark:text-emerald-100 hover:bg-emerald-50'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span
                  className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 text-white ${
                    isListening ? 'bg-red-600' : 'bg-emerald-600'
                  }`}
                >
                  {isListening ? (
                    <Square className="w-4 h-4 fill-current" />
                  ) : (
                    <Mic className="w-4 h-4" />
                  )}
                </span>
                <div className="min-w-0">
                  <p className="text-xs font-semibold">
                    {isParsingVoice
                      ? 'Filling details from your voice...'
                      : isListening
                        ? 'Listening... Tap again to stop'
                        : 'Tap to fill by voice (auto-detects language)'}
                  </p>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 truncate">
                    e.g. &ldquo;Call Rajesh to order 100 bags of rice&rdquo;
                  </p>
                </div>
              </div>
            </button>

            {/* 2. Who are you calling? */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Who are you calling?
                </span>
                <button
                  type="button"
                  onClick={switchToCustomContact}
                  className={`text-xs font-semibold inline-flex items-center gap-1 ${
                    isCustomContact
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Someone else
                </button>
              </div>

              {contacts.length > 0 && (
                <div className="grid grid-cols-1 gap-2">
                  {contacts.map((c, idx) => {
                    const selected = !isCustomContact && selectedContactId === c.id;
                    const initial = (c.name[0] || 'C').toUpperCase();
                    const tint = CONTACT_TINTS[idx % CONTACT_TINTS.length];
                    const showAvatar = Boolean(c.avatar_url && !failedAvatars[c.id]);
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => selectSavedContact(c)}
                        aria-pressed={selected}
                        className={`w-full min-h-[60px] rounded-2xl border px-3.5 py-2.5 flex items-center justify-between gap-3 text-left transition-all ${
                          selected
                            ? 'border-emerald-600 bg-emerald-50/50 dark:bg-emerald-950/30 shadow-xs'
                            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {showAvatar ? (
                            <img
                              src={c.avatar_url}
                              alt={c.name}
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setFailedAvatars((prev) => ({ ...prev, [c.id]: true }))
                              }
                              className="w-9 h-9 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                            />
                          ) : (
                            <span
                              className={`w-9 h-9 rounded-full font-semibold text-sm flex items-center justify-center shrink-0 ${tint}`}
                            >
                              {initial}
                            </span>
                          )}
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                              {c.name}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                              {c.business_name || c.phone_number} · Speaks{' '}
                              {getLanguageLabel(c.preferred_language)}
                            </p>
                          </div>
                        </div>

                        {selected && (
                          <span className="w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center shrink-0">
                            <Check className="w-3.5 h-3.5" />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {isCustomContact && (
                <div className="bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-2xl p-3.5 space-y-2.5">
                  <input
                    type="text"
                    required
                    aria-label="Person or business name"
                    value={contactName}
                    onChange={(e) => setContactName(e.target.value)}
                    placeholder="Person or business name"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-600"
                  />
                  <input
                    type="text"
                    aria-label="Phone number"
                    value={contactPhone}
                    onChange={(e) => setContactPhone(e.target.value)}
                    placeholder="Phone number (optional)"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-600"
                  />
                </div>
              )}
            </div>

            {/* 3. One-Tap Language Buttons */}
            <div className="space-y-3">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    You will speak
                  </span>
                  <button
                    type="button"
                    onClick={() => setAutoDetectLanguage((v) => !v)}
                    aria-pressed={autoDetectLanguage}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 transition-colors ${
                      autoDetectLanguage
                        ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <Sparkles className="w-3 h-3" />
                    Auto-detect {autoDetectLanguage ? 'On' : 'Off'}
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {LANGUAGES.map((l) => {
                    const active = sourceLang === l.code;
                    return (
                      <button
                        key={`src-${l.code}`}
                        type="button"
                        onClick={() => setSourceLang(l.code)}
                        className={`min-h-[44px] rounded-xl border px-2 text-xs font-semibold transition-colors ${
                          active
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        {l.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  {contactName ? `${contactName.split(' ')[0]} will hear` : 'They will hear'}
                </span>
                <div className="grid grid-cols-3 gap-2">
                  {LANGUAGES.map((l) => {
                    const active = targetLang === l.code;
                    return (
                      <button
                        key={`tgt-${l.code}`}
                        type="button"
                        onClick={() => setTargetLang(l.code)}
                        className={`min-h-[44px] rounded-xl border px-2 text-xs font-semibold transition-colors ${
                          active
                            ? 'bg-slate-900 dark:bg-slate-100 border-slate-900 dark:border-slate-100 text-white dark:text-slate-900'
                            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                        }`}
                      >
                        {l.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Clear Translation Explanation */}
            <div className="rounded-2xl bg-sky-50 dark:bg-sky-950/40 border border-sky-100 dark:border-sky-900 p-3.5 flex items-start gap-2.5">
              <Languages className="w-4 h-4 text-sky-600 dark:text-sky-400 mt-0.5 shrink-0" />
              <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                You speak <span className="font-semibold">{getLanguageLabel(sourceLang)}</span> and{' '}
                {contactName ? contactName.split(' ')[0] : 'they'} hear{' '}
                <span className="font-semibold">{getLanguageLabel(targetLang)}</span>.{' '}
                {autoDetectLanguage
                  ? 'Language auto-detection stays active if speakers switch languages mid-call.'
                  : `All translation strictly follows your selection (${getLanguageLabel(sourceLang)} ↔ ${getLanguageLabel(targetLang)}).`}
              </p>
            </div>

            {/* Topic, Scheduling & Extra Options */}
            <div className="space-y-2.5">
              <input
                type="text"
                aria-label="Call topic"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="Call topic (optional, e.g. Order 100 bags of rice)"
                className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-600"
              />
              <div className="flex flex-wrap gap-1.5">
                {QUICK_TOPICS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setTopic(preset)}
                    className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-300 transition-colors"
                  >
                    {preset}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-4 pt-1">
                <button
                  type="button"
                  onClick={() => setScheduleEnabled((v) => !v)}
                  className={`text-xs font-semibold inline-flex items-center gap-1.5 ${
                    scheduleEnabled
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <CalendarClock className="w-3.5 h-3.5" />
                  {scheduleEnabled ? 'Call scheduled (tap to call now)' : 'Schedule for later'}
                </button>

                <button
                  type="button"
                  onClick={() => setShowMoreOptions((v) => !v)}
                  className="text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {showMoreOptions ? 'Hide extra options' : 'Project & privacy options'}
                </button>
              </div>

              {scheduleEnabled && (
                <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label htmlFor="schedule-dt" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Date &amp; Time
                    </label>
                    <input
                      id="schedule-dt"
                      type="datetime-local"
                      value={scheduledLocal}
                      onChange={(e) => setScheduledLocal(e.target.value)}
                      className="w-full min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label htmlFor="schedule-reminder" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Push Reminder
                    </label>
                    <select
                      id="schedule-reminder"
                      value={reminderMinutes}
                      onChange={(e) => setReminderMinutes(Number(e.target.value))}
                      className="w-full min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-slate-100"
                    >
                      <option value={5}>5 minutes before</option>
                      <option value={15}>15 minutes before</option>
                      <option value={30}>30 minutes before</option>
                    </select>
                  </div>
                </div>
              )}

              {showMoreOptions && (
                <div className="space-y-2.5 pt-1">
                  <select
                    aria-label="Attach to Project"
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-700 dark:text-slate-200"
                  >
                    <option value="">Attach to Project (optional)</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>

                  <label className="flex items-center gap-2.5 px-1 cursor-pointer min-h-[40px]">
                    <input
                      type="checkbox"
                      checked={consent}
                      onChange={(e) => setConsent(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300 text-emerald-600"
                    />
                    <span className="text-xs text-slate-600 dark:text-slate-400 inline-flex items-center gap-1">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                      Save call recording, transcript &amp; generate AI summary
                    </span>
                  </label>
                </div>
              )}
            </div>

            {error && (
              <p role="alert" className="text-xs text-red-700 bg-red-50 dark:bg-red-950/50 dark:text-red-300 border border-red-200 dark:border-red-900 rounded-xl px-3 py-2">
                {error}
              </p>
            )}

            <button
              type="submit"
              className="w-full h-12 rounded-2xl bg-gradient-to-r from-[#10B981] to-[#0D9488] hover:from-[#059669] hover:to-[#0F766E] active:scale-[0.99] text-white font-semibold text-sm inline-flex items-center justify-center gap-2 shadow-sm transition-all"
            >
              {scheduleEnabled ? (
                <>
                  <CalendarClock className="w-4 h-4" />
                  Schedule Call with {contactName ? contactName.split(' ')[0] : 'Contact'}
                </>
              ) : (
                <>
                  <Phone className="w-4 h-4" />
                  Call {contactName ? contactName.split(' ')[0] : 'Now'}
                </>
              )}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
