import {
  BarChart3,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Circle,
  Mic,
  PackageCheck,
  Play,
  Truck,
} from 'lucide-react';
import type {
  ActionItem,
  BusinessRecord,
  CallSession,
  CallSummary,
  SupportedLanguage,
  TradeNotification,
  UserProfile,
} from '../types';
import { formatCurrency, formatDateTime, getCallPartnerName, getLanguageLabel } from '../lib/format';
import { computeTradeAnalytics } from '../lib/analytics';

interface HomeViewProps {
  user: UserProfile;
  calls: CallSession[];
  summaries: CallSummary[];
  records: BusinessRecord[];
  actionItems: ActionItem[];
  notifications?: TradeNotification[];
  onStartVoiceCall: () => void;
  onStartScheduledCall: (call: CallSession) => Promise<void>;
  onNavigate: (
    tab: 'home' | 'calls' | 'records' | 'analytics' | 'projects' | 'contacts' | 'settings'
  ) => void;
  onOpenProject?: (projectId: string | null) => void;
  onSelectCall: (callId: string) => void;
  onToggleActionItem: (item: ActionItem) => Promise<void>;
}

const GREETING_BY_LANG: Record<SupportedLanguage, string> = {
  ta: 'Vanakkam!',
  hi: 'Namaste!',
  en: 'Welcome!',
};

const AVATAR_TINTS = [
  'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300',
  'bg-violet-50 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300',
  'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300',
  'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
];

export function HomeView({
  user,
  calls,
  summaries,
  records,
  actionItems,
  notifications = [],
  onStartVoiceCall,
  onStartScheduledCall,
  onNavigate,
  onOpenProject,
  onSelectCall,
  onToggleActionItem,
}: HomeViewProps) {
  const summaryByCall = new Map(summaries.map((s) => [s.call_id, s]));
  const greeting = GREETING_BY_LANG[user.preferred_language] || 'Welcome!';
  const unreadOrderAlerts = notifications.filter((n) => !n.read).slice(0, 3);
  const openTasks = actionItems.filter((a) => a.status === 'Open').slice(0, 3);
  const scheduledCalls = calls.filter((c) => c.call_status === 'scheduled');
  const recentCalls = calls.filter((c) => c.call_status !== 'scheduled');

  const tradeAnalytics = computeTradeAnalytics(calls, records, user.id);

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      {/* Greeting */}
      <div className="pt-1">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          {greeting}
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          How can I help your business today?
        </p>
      </div>

      {/* Prominent Emerald-Teal Voice Call CTA */}
      <button
        type="button"
        onClick={onStartVoiceCall}
        className="w-full min-h-[76px] rounded-2xl bg-gradient-to-r from-[#10B981] to-[#0D9488] hover:from-[#059669] hover:to-[#0F766E] active:scale-[0.99] text-white px-5 py-4 flex items-center justify-between shadow-sm transition-all"
      >
        <div className="flex items-center gap-4 text-left">
          <div className="w-11 h-11 rounded-full bg-white/20 flex items-center justify-center shrink-0">
            <Mic className="w-5 h-5 text-white" />
          </div>
          <div>
            <p className="text-base sm:text-lg font-semibold leading-tight">
              Start a Business Call
            </p>
            <p className="text-xs text-emerald-50 mt-0.5">
              Speak in {getLanguageLabel(user.preferred_language)} · Instant translation
            </p>
          </div>
        </div>
        <ChevronRight className="w-5 h-5 text-white/90 shrink-0" />
      </button>

      {/* Compact CRM Trade Pulse Strip */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5">
            <BarChart3 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            Business Pulse
          </span>
          <button
            type="button"
            onClick={() => onNavigate('analytics')}
            className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline inline-flex items-center gap-0.5"
          >
            Analytics
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
        <div className="grid grid-cols-3 gap-2.5">
          <button
            type="button"
            onClick={() => onNavigate('calls')}
            className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700 px-3 py-2 text-left hover:border-slate-300 transition-colors"
          >
            <p className="text-[11px] text-slate-500 dark:text-slate-400">Calls Made</p>
            <p className="text-sm font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
              {tradeAnalytics.callsMadeCount}
            </p>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('analytics')}
            className="rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-100 dark:border-sky-900/60 px-3 py-2 text-left hover:border-sky-300 transition-colors"
          >
            <p className="text-[11px] text-sky-800 dark:text-sky-300">Purchases</p>
            <p className="text-sm font-bold font-mono tabular-nums text-sky-950 dark:text-sky-100 truncate mt-0.5">
              {formatCurrency(tradeAnalytics.totalPurchases, 'INR')}
            </p>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('analytics')}
            className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-100 dark:border-emerald-900/60 px-3 py-2 text-left hover:border-emerald-300 transition-colors"
          >
            <p className="text-[11px] text-emerald-800 dark:text-emerald-300">Sales</p>
            <p className="text-sm font-bold font-mono tabular-nums text-emerald-950 dark:text-emerald-100 truncate mt-0.5">
              {formatCurrency(tradeAnalytics.totalSales, 'INR')}
            </p>
          </button>
        </div>
      </div>

      {/* Upcoming Scheduled Calls (Only when scheduled calls exist) */}
      {scheduledCalls.length > 0 && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2.5 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 inline-flex items-center gap-1.5">
              <CalendarClock className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              Scheduled Calls
            </h2>
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {scheduledCalls.length} upcoming
            </span>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {scheduledCalls.slice(0, 3).map((call) => (
              <div
                key={call.id}
                className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {getCallPartnerName(call, user.id)}
                    {call.topic ? ` · ${call.topic}` : ''}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {formatDateTime(call.scheduled_at || call.started_at)} ·{' '}
                    {getLanguageLabel(call.source_language)} ↔ {getLanguageLabel(call.target_language)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void onStartScheduledCall(call)}
                  className="min-h-[34px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold inline-flex items-center gap-1 shrink-0"
                >
                  <Play className="w-3 h-3 fill-current" />
                  Start
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Open Follow-Ups (Only when user has active trade action items) */}
      {openTasks.length > 0 && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2.5 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Open Follow-ups</h2>
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {openTasks.length} pending
            </span>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {openTasks.map((item) => (
              <div key={item.id} className="py-2 first:pt-0 last:pb-0 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => void onToggleActionItem(item)}
                  aria-label={`Complete ${item.title}`}
                  className="text-slate-400 hover:text-emerald-600 shrink-0"
                >
                  {item.status === 'Done' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  ) : (
                    <Circle className="w-4 h-4" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (item.call_id.startsWith('order-') && onOpenProject) {
                      onOpenProject(item.project_id);
                    } else {
                      onSelectCall(item.call_id);
                    }
                  }}
                  className="min-w-0 flex-1 text-left"
                >
                  <p className="text-xs font-medium text-slate-800 dark:text-slate-200 truncate">
                    {item.title}
                  </p>
                  {item.due_date && (
                    <p className="text-[11px] text-slate-400">Due {item.due_date}</p>
                  )}
                </button>
                <ChevronRight className="w-3.5 h-3.5 text-slate-300 dark:text-slate-600 shrink-0" />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Order Delivery & Receipt Reminders */}
      {unreadOrderAlerts.length > 0 && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-2.5 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Order Delivery &amp; Reminders
            </h2>
            <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
              {unreadOrderAlerts.length} active
            </span>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {unreadOrderAlerts.map((notif) => (
              <button
                key={notif.id}
                type="button"
                onClick={() => {
                  if (notif.project_id && onOpenProject) {
                    onOpenProject(notif.project_id);
                  } else if (notif.call_id) {
                    onSelectCall(notif.call_id);
                  } else if (onOpenProject) {
                    onOpenProject(null);
                  }
                }}
                className="w-full py-2.5 first:pt-0 last:pb-0 flex items-start gap-3 text-left"
              >
                <span
                  className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                    notif.type === 'order_to_deliver'
                      ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                      : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {notif.type === 'order_to_deliver' ? (
                    <Truck className="w-4 h-4" />
                  ) : (
                    <PackageCheck className="w-4 h-4" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {notif.title}
                  </p>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 line-clamp-2 mt-0.5">
                    {notif.message}
                  </p>
                </div>
                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0 mt-1" />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Recent Calls Section */}
      <div className="space-y-3 pt-1">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Recent Calls</h2>
          <button
            type="button"
            onClick={() => onNavigate('calls')}
            className="min-h-[36px] px-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
          >
            See All
          </button>
        </div>

        {recentCalls.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 text-center">
            <p className="text-sm text-slate-600 dark:text-slate-400">No calls recorded yet.</p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {recentCalls.map((call, idx) => {
              const sum = summaryByCall.get(call.id);
              const partnerName = getCallPartnerName(call, user.id);
              const initial = (partnerName[0] || 'C').toUpperCase();
              const tint = AVATAR_TINTS[idx % AVATAR_TINTS.length];
              const purposeLine =
                sum?.structured_summary.main_purpose ||
                call.topic ||
                `${getLanguageLabel(call.source_language)} ↔ ${getLanguageLabel(
                  call.target_language
                )} call`;

              const statusText =
                call.call_status === 'active'
                  ? 'Live'
                  : sum?.approval_status === 'Approved'
                    ? 'Approved'
                    : sum
                      ? 'Needs Review'
                      : 'Completed';

              const statusClass =
                call.call_status === 'active' || sum?.approval_status === 'Approved'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : sum
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-slate-500 dark:text-slate-400';

              return (
                <button
                  key={call.id}
                  type="button"
                  onClick={() => onSelectCall(call.id)}
                  className="w-full min-h-[68px] bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 rounded-2xl px-4 py-3 flex items-center justify-between gap-3 text-left shadow-xs transition-all"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div
                      className={`w-10 h-10 rounded-full font-semibold text-sm flex items-center justify-center shrink-0 ${tint}`}
                    >
                      {initial}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {partnerName}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                        {purposeLine}
                      </p>
                      <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                        {formatDateTime(call.started_at)} ·{' '}
                        <span className={`font-semibold ${statusClass}`}>{statusText}</span>
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
