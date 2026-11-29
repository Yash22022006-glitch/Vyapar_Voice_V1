import type { ApprovalStatus, BusinessStatus, CallSession, SupportedLanguage } from '../types';

export const LANGUAGES: Array<{
  code: SupportedLanguage;
  name: string;
  nativeName: string;
  bcp47: string;
}> = [
  { code: 'en', name: 'English', nativeName: 'English', bcp47: 'en-IN' },
  { code: 'ta', name: 'Tamil', nativeName: 'தமிழ்', bcp47: 'ta-IN' },
  { code: 'hi', name: 'Hindi', nativeName: 'हिन्दी', bcp47: 'hi-IN' },
];

export function getLanguageLabel(code: SupportedLanguage, includeNative = false): string {
  const found = LANGUAGES.find((l) => l.code === code);
  if (!found) return code.toUpperCase();
  return includeNative && found.nativeName !== found.name
    ? `${found.name} (${found.nativeName})`
    : found.name;
}

export function getCallPartnerName(call: CallSession, currentUserId?: string): string {
  if (currentUserId && call.caller_id && call.caller_id !== currentUserId) {
    return call.caller_name || call.contact_name;
  }
  return call.contact_name;
}

export function hasCallRecording(call: CallSession): boolean {
  return Boolean(call.recording_url || call.participant_recording_url);
}

export function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.max(0, Math.floor(seconds % 60));
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatCurrency(amount: number | null, currency = 'INR'): string {
  if (amount === null || Number.isNaN(amount)) return '—';
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: currency || 'INR',
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString('en-IN')}`;
  }
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function getApprovalTone(status: ApprovalStatus): {
  textClass: string;
  label: string;
} {
  switch (status) {
    case 'Approved':
      return { textClass: 'text-emerald-700', label: 'Approved' };
    case 'Edited After Approval':
      return { textClass: 'text-teal-700', label: 'Edited After Approval' };
    case 'Under Review':
      return { textClass: 'text-amber-700', label: 'Under Review' };
    case 'AI Draft':
    default:
      return { textClass: 'text-amber-700', label: 'AI Draft' };
  }
}

export function getBusinessStatusTone(status: BusinessStatus): string {
  switch (status) {
    case 'Agreed':
    case 'Ordered':
    case 'Delivered':
      return 'text-emerald-700';
    case 'Negotiating':
    case 'Proposed':
      return 'text-amber-700';
    case 'Cancelled':
      return 'text-red-700';
    case 'Discussed':
    default:
      return 'text-slate-600';
  }
}
