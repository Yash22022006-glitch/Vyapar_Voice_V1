import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { CheckCircle2, Download, Mic, Square, Upload } from 'lucide-react';
import type { CallSession, TeamMember, UserProfile } from '../types';
import { formatDuration } from '../lib/format';
import { apiFetch } from '../lib/api';
import { saveCallRecordingMetaFs } from '../lib/firestoreStore';

interface CallRecordingProofControlsProps {
  call: CallSession;
  currentUserId?: string;
  user?: UserProfile | null;
  actor?: TeamMember;
  canEdit?: boolean;
  compact?: boolean;
  onSaved: () => Promise<void>;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      resolve(result.split(',')[1] ?? '');
    };
    reader.onerror = () => reject(new Error('Failed to read audio recording.'));
    reader.readAsDataURL(blob);
  });
}

export function CallRecordingProofControls({
  call,
  currentUserId,
  user = null,
  actor,
  canEdit = true,
  compact = false,
  onSaved,
}: CallRecordingProofControlsProps) {
  const isParticipant = Boolean(currentUserId && call.caller_id !== currentUserId);
  const party: 'caller' | 'participant' = isParticipant ? 'participant' : 'caller';

  const [recording, setRecording] = useState<boolean>(false);
  const [recSeconds, setRecSeconds] = useState<number>(0);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [notice, setNotice] = useState<string>('');

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const timerRef = useRef<number | null>(null);
  const startMsRef = useRef<number>(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  async function uploadRecordingBlob(blob: Blob, durationSec: number) {
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const base64 = await blobToBase64(blob);
      if (!base64 || base64.length < 32) {
        throw new Error('Recording audio was empty.');
      }
      const res = await apiFetch(`/api/calls/${call.id}/recording?party=${party}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          party,
          audio_base64: base64,
          mime_type: (blob.type || 'audio/webm').split(';')[0],
          duration_seconds: durationSec,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Could not save call recording.');
      }
      const fallbackUser: UserProfile = user ?? {
        id: currentUserId || call.caller_id,
        name: isParticipant ? call.contact_name : call.caller_name || 'Merchant',
        email: '',
        phone: '',
        business_name: '',
        preferred_language: call.source_language,
        avatar_url: '',
        created_at: call.created_at,
      };
      const effectiveWsId = call.workspace_id || actor?.workspace_id || '';
      const fallbackActor: TeamMember = actor ?? {
        id: 'mem-proof',
        workspace_id: effectiveWsId,
        name: fallbackUser.name,
        email: fallbackUser.email,
        phone: fallbackUser.phone || '',
        role: 'Owner',
        preferred_language: fallbackUser.preferred_language,
        status: 'Active',
        created_at: call.created_at,
      };
      await saveCallRecordingMetaFs(
        effectiveWsId,
        fallbackUser,
        fallbackActor,
        call.id,
        party,
        data.recording_url,
        data.recording_duration_seconds ?? durationSec
      );
      await onSaved();
      setNotice('Call recording saved as verifiable proof.');
      window.setTimeout(() => setNotice(''), 3500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to store recording.');
    } finally {
      setSaving(false);
    }
  }

  async function handleStartMicRecording() {
    setError('');
    setNotice('');
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Microphone recording is unavailable in this browser. Upload an audio file instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];

      const mimeCandidates = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/ogg;codecs=opus',
        'audio/mp4',
      ];
      const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m));
      const recorder = chosenMime
        ? new MediaRecorder(stream, { mimeType: chosenMime })
        : new MediaRecorder(stream);

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        if (timerRef.current) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        const durationSec = Math.max(1, Math.round((Date.now() - startMsRef.current) / 1000));
        const mime = (recorder.mimeType || chosenMime || 'audio/webm').split(';')[0];
        const blob = new Blob(chunksRef.current, { type: mime });
        setRecording(false);
        setRecSeconds(0);
        if (blob.size > 200) {
          void uploadRecordingBlob(blob, durationSec);
        }
      };

      startMsRef.current = Date.now();
      setRecSeconds(0);
      setRecording(true);
      timerRef.current = window.setInterval(() => {
        setRecSeconds(Math.max(0, Math.floor((Date.now() - startMsRef.current) / 1000)));
      }, 500);
      mediaRecorderRef.current = recorder;
      recorder.start(250);
    } catch {
      setError('Microphone permission denied. Upload an audio file or allow mic access.');
    }
  }

  function handleStopMicRecording() {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  }

  async function handleFileSelected(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      setError('Audio file must be under 20MB.');
      return;
    }
    await uploadRecordingBlob(file, call.duration_seconds || 0);
  }

  const recordingsToShow: Array<{
    key: string;
    label: string;
    url: string;
    duration: number;
    filename: string;
  }> = [];

  if (call.recording_url) {
    recordingsToShow.push({
      key: 'caller',
      label: call.caller_name ? `${call.caller_name} Recording` : 'Call Audio Recording',
      url: call.recording_url,
      duration: call.recording_duration_seconds ?? call.duration_seconds,
      filename: `vyaparvoice-${call.room_code}-caller.webm`,
    });
  }
  if (call.participant_recording_url) {
    recordingsToShow.push({
      key: 'participant',
      label: `${call.contact_name || 'Seller'} Recording`,
      url: call.participant_recording_url,
      duration: call.participant_recording_duration_seconds ?? call.duration_seconds,
      filename: `vyaparvoice-${call.room_code}-party2.webm`,
    });
  }

  const currentPartyHasRecording = isParticipant
    ? Boolean(call.participant_recording_url)
    : Boolean(call.recording_url);

  return (
    <div className={compact ? 'w-full min-w-0 space-y-2 overflow-hidden' : 'w-full min-w-0 space-y-2.5 overflow-hidden'}>
      {recordingsToShow.map((rec) => (
        <div
          key={rec.key}
          className={`w-full min-w-0 overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 ${
            compact ? 'p-2.5 space-y-1.5' : 'p-3 space-y-2'
          }`}
        >
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <span className="w-6 h-6 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <Mic className="w-3 h-3" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {rec.label}
                </p>
                <p className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate">
                  {formatDuration(rec.duration)}
                </p>
              </div>
            </div>
            <a
              href={rec.url}
              download={rec.filename}
              className="min-h-[28px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1 shrink-0"
            >
              <Download className="w-3 h-3" />
              Save
            </a>
          </div>
          <div className="w-full min-w-0 overflow-hidden">
            <audio
              controls
              preload="metadata"
              src={rec.url}
              aria-label={`${rec.label} for room ${call.room_code}`}
              className="block w-full max-w-full min-w-0 h-8"
            />
          </div>
        </div>
      ))}

      {canEdit && (
        <div className="w-full min-w-0">
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*"
            className="hidden"
            aria-label="Upload call audio recording file"
            onChange={(e) => void handleFileSelected(e)}
          />
          {recording ? (
            <button
              type="button"
              onClick={handleStopMicRecording}
              className="w-full min-h-[36px] px-3 rounded-xl bg-red-600 hover:bg-red-700 text-white text-[11px] font-semibold inline-flex items-center justify-center gap-1.5"
            >
              <Square className="w-3 h-3 fill-current shrink-0" />
              <span className="truncate">Stop &amp; Save ({formatDuration(recSeconds)})</span>
            </button>
          ) : (
            <div className="grid grid-cols-2 gap-2 w-full min-w-0">
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleStartMicRecording()}
                className="min-w-0 w-full min-h-[34px] px-2.5 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/40 hover:bg-emerald-100/70 text-emerald-800 dark:text-emerald-300 text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                <Mic className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  {saving ? 'Saving...' : currentPartyHasRecording ? 'Re-record' : 'Record Proof'}
                </span>
              </button>
              <button
                type="button"
                disabled={saving || recording}
                onClick={() => fileInputRef.current?.click()}
                className="min-w-0 w-full min-h-[34px] px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Attach File</span>
              </button>
            </div>
          )}
        </div>
      )}

      {notice && (
        <p className="text-[11px] text-emerald-700 dark:text-emerald-300 flex items-center gap-1 min-w-0">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">{notice}</span>
        </p>
      )}
      {error && (
        <p role="alert" className="text-[11px] text-red-700 dark:text-red-300 break-words">
          {error}
        </p>
      )}
    </div>
  );
}
