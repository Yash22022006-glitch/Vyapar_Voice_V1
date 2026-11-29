import { useEffect, useState } from 'react';
import {
  BellRing,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  ListChecks,
  PackageCheck,
  Phone,
  Truck,
  X,
} from 'lucide-react';
import type { ActionItem, CallSession, CallSummary, TradeNotification } from '../types';
import { formatDateTime, getCallPartnerName } from '../lib/format';
import {
  getNotificationPermission,
  requestNotificationPermission,
  sendLocalPushNotification,
} from '../lib/notifications';

interface NotificationPopoverProps {
  open: boolean;
  userId?: string;
  calls: CallSession[];
  summaries: CallSummary[];
  actionItems: ActionItem[];
  notifications?: TradeNotification[];
  onClose: () => void;
  onOpenCallSummary: (callId: string) => void;
  onOpenProject?: (projectId: string | null) => void;
  onMarkNotificationRead?: (id: string) => Promise<void>;
  onResumeCall: (call: CallSession) => void;
  onStartScheduledCall: (call: CallSession) => Promise<void>;
  onToggleActionItem: (item: ActionItem) => Promise<void>;
  onViewAllPending: () => void;
}

export function NotificationPopover({
  open,
  userId,
  calls,
  summaries,
  actionItems,
  notifications = [],
  onClose,
  onOpenCallSummary,
  onOpenProject,
  onMarkNotificationRead,
  onResumeCall,
  onStartScheduledCall,
  onToggleActionItem,
  onViewAllPending,
}: NotificationPopoverProps) {
  const [pushPerm, setPushPerm] = useState(getNotificationPermission());

  useEffect(() => {
    if (!open) return;
    setPushPerm(getNotificationPermission());
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const callById = new Map(calls.map((c) => [c.id, c]));
  const activeCalls = calls.filter((c) => c.call_status === 'active');
  const scheduledCalls = calls.filter((c) => c.call_status === 'scheduled');
  const pendingSummaries = summaries.filter(
    (s) => s.approval_status === 'AI Draft' || s.approval_status === 'Under Review'
  );
  const openTasks = actionItems.filter((a) => a.status === 'Open');
  const unreadTradeNotifs = notifications.filter((n) => !n.read);

  const totalAlerts =
    unreadTradeNotifs.length +
    activeCalls.length +
    scheduledCalls.length +
    pendingSummaries.length +
    openTasks.length;

  async function handleEnablePush() {
    const res = await requestNotificationPermission();
    setPushPerm(res);
    if (res === 'granted') {
      await sendLocalPushNotification(
        'VyaparVoice Alerts Enabled',
        'You will receive reminders for scheduled calls and pending order approvals.',
        'vv-push-enabled'
      );
    }
  }

  return (
    <>
      <div
        className="fixed inset-0 z-40 bg-slate-900/15 dark:bg-slate-950/50"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-label="Notifications"
        className="fixed right-3 sm:right-6 top-[58px] z-50 w-[min(22rem,calc(100vw-1.5rem))] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl overflow-hidden flex flex-col"
      >
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Notifications</h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              {totalAlerts === 0
                ? 'Everything reviewed'
                : `${totalAlerts} item${totalAlerts === 1 ? '' : 's'} need attention`}
            </p>
          </div>
          <div className="flex items-center gap-1">
            {pushPerm === 'default' && (
              <button
                type="button"
                onClick={() => void handleEnablePush()}
                className="min-h-[32px] px-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold inline-flex items-center gap-1"
              >
                <BellRing className="w-3 h-3" />
                Enable Push
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close notifications"
              className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="max-h-[58dvh] touch-scroll divide-y divide-slate-100 dark:divide-slate-800">
          {totalAlerts === 0 ? (
            <div className="p-6 text-center space-y-2">
              <div className="w-10 h-10 rounded-full bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                You&apos;re all caught up
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                No pending call summaries or open follow-up items right now.
              </p>
            </div>
          ) : (
            <>
              {/* Cross-User Order Delivery & Fulfillment Notifications */}
              {unreadTradeNotifs.map((notif) => {
                const isDeliveryTask = notif.type === 'order_to_deliver';
                const isDelivered = notif.type === 'order_delivered';
                return (
                  <button
                    key={`notif-trade-${notif.id}`}
                    type="button"
                    onClick={() => {
                      if (notif.project_id && onOpenProject) {
                        onOpenProject(notif.project_id);
                      } else if (notif.call_id) {
                        onOpenCallSummary(notif.call_id);
                      } else if (onOpenProject) {
                        onOpenProject(null);
                      }
                      if (notif.type === 'order_completed' && onMarkNotificationRead) {
                        void onMarkNotificationRead(notif.id);
                      }
                      onClose();
                    }}
                    className={`w-full px-4 py-3 flex items-start gap-3 text-left transition-colors ${
                      isDelivered
                        ? 'bg-emerald-50/50 dark:bg-emerald-950/30 hover:bg-emerald-50 dark:hover:bg-emerald-950/50'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <span
                      className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                        isDeliveryTask
                          ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                          : isDelivered
                            ? 'bg-emerald-600 text-white'
                            : 'bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300'
                      }`}
                    >
                      {isDeliveryTask ? (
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
                      <p className="text-[10px] font-medium text-emerald-700 dark:text-emerald-400 mt-1">
                        {formatDateTime(notif.created_at)}
                      </p>
                    </div>
                    <ChevronRight className="w-4 h-4 text-slate-400 shrink-0 mt-1" />
                  </button>
                );
              })}

              {/* Active Live Calls */}
              {activeCalls.map((call) => (
                <button
                  key={`notif-live-${call.id}`}
                  type="button"
                  onClick={() => {
                    onResumeCall(call);
                    onClose();
                  }}
                  className="w-full px-4 py-3 flex items-start gap-3 text-left bg-emerald-50/40 dark:bg-emerald-950/30 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 transition-colors"
                >
                  <span className="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 mt-0.5">
                    <Phone className="w-4 h-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      Live call: {getCallPartnerName(call, userId)}
                    </p>
                    <p className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium mt-0.5">
                      Room {call.room_code} · Tap to rejoin
                    </p>
                  </div>
                  <ChevronRight className="w-4 h-4 text-emerald-600 shrink-0 mt-1" />
                </button>
              ))}

              {/* Scheduled Calls */}
              {scheduledCalls.map((call) => (
                <button
                  key={`notif-sched-${call.id}`}
                  type="button"
                  onClick={() => {
                    void onStartScheduledCall(call);
                    onClose();
                  }}
                  className="w-full px-4 py-3 flex items-start gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors"
                >
                  <span className="w-8 h-8 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 flex items-center justify-center shrink-0 mt-0.5">
                    <CalendarClock className="w-4 h-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      Scheduled: {getCallPartnerName(call, userId)}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {formatDateTime(call.scheduled_at || call.started_at)} · Tap to start
                    </p>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0 mt-1" />
                </button>
              ))}

              {/* Pending Call Approvals */}
              {pendingSummaries.map((sum) => {
                const call = callById.get(sum.call_id);
                return (
                  <button
                    key={`notif-sum-${sum.id}`}
                    type="button"
                    onClick={() => {
                      onOpenCallSummary(sum.call_id);
                      onClose();
                    }}
                    className="w-full px-4 py-3 flex items-start gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors"
                  >
                    <span className="w-8 h-8 rounded-xl bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0 mt-0.5">
                      <ClipboardCheck className="w-4 h-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        Approve summary · {call ? getCallPartnerName(call, userId) : 'Business Call'}
                      </p>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400 line-clamp-2 mt-0.5">
                        {sum.structured_summary.main_purpose || sum.summary_text}
                      </p>
                      <p className="text-[10px] text-amber-700 dark:text-amber-400 font-medium mt-1">
                        {sum.approval_status === 'AI Draft' ? 'Awaiting approval' : 'Under review'} ·{' '}
                        {formatDateTime(sum.updated_at)}
                      </p>
                    </div>
                    <ChevronRight className="w-4 h-4 text-slate-400 shrink-0 mt-1" />
                  </button>
                );
              })}

              {/* Open Follow-up Action Items */}
              {openTasks.slice(0, 5).map((item) => {
                const call = callById.get(item.call_id);
                return (
                  <div
                    key={`notif-act-${item.id}`}
                    className="px-4 py-3 flex items-start gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => void onToggleActionItem(item)}
                      aria-label={`Mark "${item.title}" as done`}
                      className="w-8 h-8 rounded-xl bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 hover:bg-emerald-50 hover:text-emerald-700 flex items-center justify-center shrink-0 mt-0.5 transition-colors"
                    >
                      <ListChecks className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onOpenCallSummary(item.call_id);
                        onClose();
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {item.title}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                        {call ? getCallPartnerName(call, userId) : item.assigned_to}
                        {item.due_date ? ` · Due ${item.due_date}` : ''}
                      </p>
                    </button>
                  </div>
                );
              })}
            </>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            onViewAllPending();
            onClose();
          }}
          className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800/60 hover:bg-slate-100 dark:hover:bg-slate-800 border-t border-slate-100 dark:border-slate-800 text-xs font-semibold text-emerald-700 dark:text-emerald-400 flex items-center justify-between transition-colors"
        >
          <span>Review all pending records</span>
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>
    </>
  );
}
