import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  Bell,
  Cloud,
  FolderKanban,
  Home,
  LogIn,
  LogOut,
  Menu,
  MessageSquareText,
  Moon,
  Phone,
  Sun,
  UserPlus,
  Users,
} from 'lucide-react';
import type {
  ActionItem,
  CallSession,
  CallTranscriptSegment,
  Contact,
  RateLimitSnapshot,
  SupportedLanguage,
  UsageMetrics,
  UserPreferences,
} from './types';
import { auth, googleProvider } from './firebase';
import {
  buildWorkspaceBootstrap,
  createCallFs,
  ensureUserSeededInFirestore,
  fetchLocalWorkspaceSnapshot,
  joinRoomByCodeFs,
  markNotificationReadFs,
  startScheduledCallFs,
  subscribeWorkspaceData,
  toggleActionItemFs,
  updateProfileFs,
  type WorkspaceSnapshotData,
} from './lib/firestoreStore';
import { getCallPartnerName, getLanguageLabel, LANGUAGES } from './lib/format';
import { apiFetch, setApiContext } from './lib/api';
import { sendLocalPushNotification } from './lib/notifications';
import { BrandMark } from './components/BrandMark';
import { HomeView } from './components/HomeView';
import { StartCallFlow } from './components/StartCallFlow';
import { ActiveCallView } from './components/ActiveCallView';
import { CallDetailSummaryView } from './components/CallDetailSummaryView';
import { CallsView } from './components/CallsView';
import { ProjectsView } from './components/ProjectsView';
import { ContactsView } from './components/ContactsView';
import { AssistantView, type AssistantMessage } from './components/AssistantView';
import { SettingsView } from './components/SettingsView';
import { NotificationPopover } from './components/NotificationPopover';
import { OfflineIndicator } from './components/PWAInstallButton';

type AppTab = 'home' | 'calls' | 'projects' | 'contacts' | 'assistant' | 'settings';

const LOGGED_OUT_KEY = 'vyaparvoice_signed_out';
const THEME_KEY = 'vyaparvoice_theme';
const WORKSPACE_KEY = 'vyaparvoice_ws_id';
const MEMBER_KEY = 'vyaparvoice_member_id';

const DEFAULT_USAGE: UsageMetrics = {
  period_start: new Date().toISOString(),
  total_requests: 0,
  ai_translations: 0,
  stt_requests: 0,
  tts_requests: 0,
  ai_summaries: 0,
  batch_translations: 0,
  assistant_queries: 0,
  webrtc_calls: 0,
  rate_limited_count: 0,
  estimated_tokens: 0,
  last_updated_at: new Date().toISOString(),
};

const DEFAULT_RATE_LIMIT: RateLimitSnapshot = {
  general_limit: 120,
  general_remaining: 120,
  ai_limit: 60,
  ai_remaining: 60,
  reset_in_seconds: 3600,
};

const BOTTOM_TABS: Array<{
  id: 'home' | 'calls' | 'projects' | 'contacts' | 'assistant';
  label: string;
  icon: typeof Home;
}> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'calls', label: 'Calls', icon: Phone },
  { id: 'projects', label: 'Projects', icon: FolderKanban },
  { id: 'contacts', label: 'Contacts', icon: Users },
  { id: 'assistant', label: 'Assistant', icon: MessageSquareText },
];

export default function App() {
  const [fbUser, setFbUser] = useState<FirebaseUser | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [authBusy, setAuthBusy] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string>('');
  const [aiKeyConfigured, setAiKeyConfigured] = useState<boolean>(true);

  const [snapData, setSnapData] = useState<WorkspaceSnapshotData | null>(null);
  const [usageMetrics, setUsageMetrics] = useState<UsageMetrics>(DEFAULT_USAGE);
  const [rateLimit, setRateLimit] = useState<RateLimitSnapshot>(DEFAULT_RATE_LIMIT);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string>('');

  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>(() => {
    try {
      return window.localStorage.getItem(WORKSPACE_KEY) || '';
    } catch {
      return '';
    }
  });
  const [activeMemberId, setActiveMemberId] = useState<string>(() => {
    try {
      return window.localStorage.getItem(MEMBER_KEY) || '';
    } catch {
      return '';
    }
  });

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = window.localStorage.getItem(THEME_KEY);
      if (saved === 'dark' || saved === 'light') return saved;
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  const [isLoggedOut, setIsLoggedOut] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(LOGGED_OUT_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [showSwitchAccount, setShowSwitchAccount] = useState<boolean>(false);
  const [loginName, setLoginName] = useState<string>('');
  const [loginBusiness, setLoginBusiness] = useState<string>('');
  const [loginEmail, setLoginEmail] = useState<string>('');
  const [loginLang, setLoginLang] = useState<SupportedLanguage>('en');
  const [signingIn, setSigningIn] = useState<boolean>(false);

  const [notificationsOpen, setNotificationsOpen] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<AppTab>('home');
  const [callsViewMode, setCallsViewMode] = useState<'calls' | 'records' | 'analytics'>('records');
  const [callsFilter, setCallsFilter] = useState<
    'all' | 'orders' | 'inquiries' | 'pending' | 'scheduled'
  >('all');
  const [selectedCallId, setSelectedCallId] = useState<string | null>(null);
  const [callSetupState, setCallSetupState] = useState<{
    step: 'voice' | 'confirm';
    contact?: Contact | null;
  } | null>(null);
  const [activeCall, setActiveCall] = useState<{
    call: CallSession;
    role: 'caller' | 'participant';
    initialTranscripts: CallTranscriptSegment[];
  } | null>(null);
  const [isCallMinimized, setIsCallMinimized] = useState<boolean>(false);
  const [targetProjectId, setTargetProjectId] = useState<string | null>(null);
  const [assistantMessages, setAssistantMessages] = useState<AssistantMessage[]>([]);

  const notifiedCallIdsRef = useRef<Set<string>>(new Set());
  const notifiedTradeIdsRef = useRef<Set<string>>(new Set());
  const roomParamHandledRef = useRef<boolean>(false);

  const workspace = useMemo(
    () =>
      snapData
        ? buildWorkspaceBootstrap(snapData, activeWorkspaceId, activeMemberId, usageMetrics, rateLimit)
        : null,
    [snapData, activeWorkspaceId, activeMemberId, usageMetrics, rateLimit]
  );

  const handleCloseNotifications = useCallback(() => {
    setNotificationsOpen(false);
  }, []);

  // Apply dark mode class to <html>
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  // Keep API context headers synchronized for AI/RTC and Local Mode endpoints
  useEffect(() => {
    setApiContext(
      workspace?.active_workspace.id || activeWorkspaceId,
      workspace?.active_member.id || activeMemberId,
      workspace?.user.id || fbUser?.uid || ''
    );
  }, [
    workspace?.active_workspace.id,
    workspace?.active_member.id,
    workspace?.user.id,
    activeWorkspaceId,
    activeMemberId,
    fbUser?.uid,
  ]);

  // Check whether Gemini API key is configured on the server
  useEffect(() => {
    void apiFetch('/api/health')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { geminiConfigured?: boolean } | null) => {
        if (data && typeof data.geminiConfigured === 'boolean') {
          setAiKeyConfigured(data.geminiConfigured);
        }
      })
      .catch(() => {
        // ignore health check error
      });
  }, []);

  const refreshUsage = useCallback(async () => {
    try {
      const res = await apiFetch('/api/usage');
      if (res.ok) {
        const data = (await res.json()) as {
          usage_metrics?: UsageMetrics;
          rate_limit?: RateLimitSnapshot;
        };
        if (data.usage_metrics) setUsageMetrics(data.usage_metrics);
        if (data.rate_limit) setRateLimit(data.rate_limit);
      }
    } catch {
      // ignore non-fatal telemetry poll error
    }
  }, []);

  const refreshWorkspace = useCallback(async () => {
    if (!auth.currentUser) {
      const [localSnap] = await Promise.all([fetchLocalWorkspaceSnapshot(), refreshUsage()]);
      setSnapData(localSnap);
      return;
    }
    await refreshUsage();
  }, [refreshUsage]);

  // Firebase Auth listener with automatic Local Workspace fallback (no secret keys or login wall required)
  useEffect(() => {
    let unsubSnap: (() => void) | null = null;
    const guard = { cancelled: false };

    const unsubAuth = onAuthStateChanged(auth, async (currentUser) => {
      if (unsubSnap) {
        unsubSnap();
        unsubSnap = null;
      }

      setFbUser(currentUser);
      setAuthError('');
      setLoading(true);
      setAuthReady(true);

      if (!currentUser) {
        try {
          const localSnap = await fetchLocalWorkspaceSnapshot();
          if (guard.cancelled) return;
          setSnapData(localSnap);
          setLoadError('');
        } catch (err) {
          if (!guard.cancelled) {
            setLoadError(
              err instanceof Error ? err.message : 'Unable to load VyaparVoice workspace.'
            );
          }
        } finally {
          if (!guard.cancelled) setLoading(false);
        }
        return;
      }

      try {
        await ensureUserSeededInFirestore(currentUser);
        if (guard.cancelled) return;

        unsubSnap = subscribeWorkspaceData(currentUser.uid, (nextSnap) => {
          if (guard.cancelled) return;
          setSnapData(nextSnap);
          if (
            nextSnap.profile.preferences?.theme === 'dark' ||
            nextSnap.profile.preferences?.theme === 'light'
          ) {
            setTheme(nextSnap.profile.preferences.theme);
          }
          setLoadError('');
          setLoading(false);
        });
      } catch (err) {
        if (!guard.cancelled) {
          setLoadError(
            err instanceof Error ? err.message : 'Unable to connect to VyaparVoice cloud database.'
          );
          setLoading(false);
        }
      }
    });

    return () => {
      guard.cancelled = true;
      unsubAuth();
      if (unsubSnap) unsubSnap();
    };
  }, []);

  // Poll lightweight AI/RTC stats (and refresh local state when not signed into Firestore)
  useEffect(() => {
    if (!authReady || isLoggedOut || (activeCall && !isCallMinimized)) return;
    void refreshUsage();
    const timer = window.setInterval(() => {
      if (!document.hidden) {
        if (!auth.currentUser) {
          void refreshWorkspace().catch(() => {});
        } else {
          void refreshUsage();
        }
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [authReady, isLoggedOut, activeCall, isCallMinimized, refreshUsage, refreshWorkspace]);

  const joinRoomByCode = useCallback(
    async (roomCode: string) => {
      if (!workspace || !snapData) {
        throw new Error('Workspace is not ready yet. Please try again in a moment.');
      }
      const joined = await joinRoomByCodeFs(
        workspace.active_workspace.id,
        workspace.user,
        roomCode,
        snapData.calls,
        snapData.transcripts
      );
      setCallSetupState(null);
      setSelectedCallId(null);
      setNotificationsOpen(false);
      setIsCallMinimized(false);
      setActiveCall({
        call: joined.call,
        role: joined.role,
        initialTranscripts: joined.transcripts,
      });
      if (!auth.currentUser) {
        await refreshWorkspace();
      }
    },
    [workspace, snapData, refreshWorkspace]
  );

  // Handle ?room=VV-XXXXXX deep link once workspace is loaded
  useEffect(() => {
    if (roomParamHandledRef.current || !workspace || !snapData || isLoggedOut) return;
    const params = new URLSearchParams(window.location.search);
    const roomParam = params.get('room');
    if (roomParam) {
      roomParamHandledRef.current = true;
      joinRoomByCode(roomParam).catch(() => {
        // Ignore invalid room param
      });
    } else {
      roomParamHandledRef.current = true;
    }
  }, [workspace, snapData, isLoggedOut, joinRoomByCode]);

  // Scheduled call & cross-user order notification background check
  useEffect(() => {
    if (!workspace) return;
    const checkReminders = () => {
      const now = Date.now();
      for (const call of workspace.calls) {
        if (call.call_status !== 'scheduled' || !call.scheduled_at) continue;
        if (notifiedCallIdsRef.current.has(call.id)) continue;

        const schedMs = new Date(call.scheduled_at).getTime();
        const leadMs = (call.reminder_minutes ?? 15) * 60_000;
        const diff = schedMs - now;

        if (diff <= leadMs && diff >= -5 * 60_000) {
          notifiedCallIdsRef.current.add(call.id);
          void sendLocalPushNotification(
            `Upcoming Call: ${getCallPartnerName(call, workspace.user.id)}`,
            `Room ${call.room_code}${call.topic ? ` · ${call.topic}` : ''} is scheduled soon.`,
            `call-reminder-${call.id}`
          );
        }
      }

      for (const notif of workspace.notifications ?? []) {
        if (notif.read || notifiedTradeIdsRef.current.has(notif.id)) continue;
        notifiedTradeIdsRef.current.add(notif.id);
        if (notif.type === 'order_to_deliver' || notif.type === 'order_delivered') {
          void sendLocalPushNotification(notif.title, notif.message, `trade-notif-${notif.id}`);
        }
      }
    };
    checkReminders();
    const timer = window.setInterval(checkReminders, 30_000);
    return () => window.clearInterval(timer);
  }, [workspace]);

  async function handleGoogleSignIn() {
    setAuthBusy(true);
    setAuthError('');
    try {
      await signInWithPopup(auth, googleProvider);
      try {
        window.localStorage.removeItem(LOGGED_OUT_KEY);
      } catch {
        // ignore
      }
      setIsLoggedOut(false);
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Google Sign-In failed. Please try again.'
      );
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleGoogleSignOut() {
    setAuthError('');
    setActiveCall(null);
    setIsCallMinimized(false);
    setCallSetupState(null);
    setSelectedCallId(null);
    setNotificationsOpen(false);
    setShowSwitchAccount(false);
    await signOut(auth);
  }

  async function handleRetryConnection() {
    setLoading(true);
    setLoadError('');
    try {
      if (fbUser) {
        await ensureUserSeededInFirestore(fbUser);
      }
      await refreshWorkspace();
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Unable to connect to VyaparVoice workspace.'
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleStartCall(payload: {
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
  }) {
    if (!workspace || !snapData) {
      throw new Error('Workspace is still loading.');
    }
    const created = await createCallFs(
      workspace.active_workspace.id,
      workspace.user,
      workspace.active_member,
      workspace.contacts,
      snapData.workspaces,
      payload
    );
    setCallSetupState(null);
    setSelectedCallId(null);
    setNotificationsOpen(false);

    if (created.call_status === 'scheduled') {
      setActiveTab('calls');
      setCallsViewMode('calls');
      setCallsFilter('scheduled');
      await refreshWorkspace();
      return;
    }

    setIsCallMinimized(false);
    setActiveCall({
      call: created,
      role: 'caller',
      initialTranscripts: [],
    });
    await refreshWorkspace();
  }

  async function handleStartScheduledCall(call: CallSession) {
    if (!workspace) return;
    const updated = await startScheduledCallFs(
      workspace.active_workspace.id,
      workspace.active_member,
      call
    );
    setCallSetupState(null);
    setSelectedCallId(null);
    setNotificationsOpen(false);
    setIsCallMinimized(false);
    setActiveCall({
      call: updated,
      role: 'caller',
      initialTranscripts: [],
    });
    await refreshWorkspace();
  }

  const handleCallEnded = useCallback(
    async (callId: string) => {
      setActiveCall(null);
      setIsCallMinimized(false);
      setActiveTab('calls');
      setCallsViewMode('calls');
      setSelectedCallId(callId);
      await refreshWorkspace();
    },
    [refreshWorkspace]
  );

  async function handleUpdateProfile(patch: {
    name?: string;
    business_name?: string;
    email?: string;
    phone?: string;
    preferred_language?: SupportedLanguage;
    preferences?: Partial<UserPreferences>;
  }) {
    if (!workspace || !snapData) return;
    if (patch.preferences?.theme === 'dark' || patch.preferences?.theme === 'light') {
      setTheme(patch.preferences.theme);
    }
    await updateProfileFs(
      workspace.active_workspace.id,
      workspace.active_member,
      snapData.profile.preferences,
      patch
    );
    if (!auth.currentUser) {
      await refreshWorkspace();
    }
  }

  async function handleToggleThemeButton() {
    const nextTheme = theme === 'dark' ? 'light' : 'dark';
    setTheme(nextTheme);
    if (workspace) {
      await handleUpdateProfile({
        preferences: {
          preserve_numbers: workspace.user.preferences?.preserve_numbers ?? true,
          auto_speak: workspace.user.preferences?.auto_speak ?? true,
          default_consent: workspace.user.preferences?.default_consent ?? true,
          approval_reminders: workspace.user.preferences?.approval_reminders ?? true,
          push_notifications: workspace.user.preferences?.push_notifications ?? false,
          theme: nextTheme,
        },
      });
    }
  }

  async function handleToggleActionItem(item: ActionItem) {
    await toggleActionItemFs(item);
    if (!auth.currentUser) {
      await refreshWorkspace();
    }
  }

  function handleSelectWorkspace(workspaceId: string) {
    setActiveWorkspaceId(workspaceId);
    setActiveMemberId('');
    try {
      window.localStorage.setItem(WORKSPACE_KEY, workspaceId);
      window.localStorage.removeItem(MEMBER_KEY);
    } catch {
      // ignore
    }
    if (workspace && snapData && auth.currentUser) {
      void updateProfileFs(
        '',
        workspace.active_member,
        snapData.profile.preferences,
        { activeWorkspaceId: workspaceId }
      );
    }
  }

  function handleSelectMember(memberId: string) {
    setActiveMemberId(memberId);
    try {
      window.localStorage.setItem(MEMBER_KEY, memberId);
    } catch {
      // ignore
    }
  }

  function handleLogout() {
    try {
      window.localStorage.setItem(LOGGED_OUT_KEY, 'true');
    } catch {
      // ignore storage errors
    }
    setActiveCall(null);
    setIsCallMinimized(false);
    setCallSetupState(null);
    setSelectedCallId(null);
    setNotificationsOpen(false);
    setActiveTab('home');
    setShowSwitchAccount(false);
    setIsLoggedOut(true);
  }

  function handleSelectAccount(workspaceId: string) {
    setActiveWorkspaceId(workspaceId);
    setActiveMemberId('');
    setAssistantMessages([]);
    setTargetProjectId(null);
    setActiveTab('home');
    try {
      window.localStorage.setItem(WORKSPACE_KEY, workspaceId);
      window.localStorage.removeItem(MEMBER_KEY);
      window.localStorage.removeItem(LOGGED_OUT_KEY);
    } catch {
      // ignore storage errors
    }
    setIsLoggedOut(false);
    if (workspace && snapData && auth.currentUser) {
      void updateProfileFs(
        '',
        workspace.active_member,
        snapData.profile.preferences,
        { activeWorkspaceId: workspaceId }
      );
    }
  }

  function handleOpenProject(projectId: string | null) {
    setCallSetupState(null);
    setSelectedCallId(null);
    setNotificationsOpen(false);
    if (activeCall) {
      setIsCallMinimized(true);
    }
    setTargetProjectId(projectId);
    setActiveTab('projects');
  }

  async function handleMarkNotificationRead(notifId: string) {
    await markNotificationReadFs(notifId);
    if (!auth.currentUser) {
      await refreshWorkspace();
    }
  }

  function handleQuickSignIn() {
    try {
      window.localStorage.removeItem(LOGGED_OUT_KEY);
    } catch {
      // ignore storage errors
    }
    setIsLoggedOut(false);
  }

  async function handleSwitchAccountSignIn(e: FormEvent) {
    e.preventDefault();
    if (!loginName.trim() || !loginBusiness.trim()) return;
    setSigningIn(true);
    try {
      await handleUpdateProfile({
        name: loginName.trim(),
        business_name: loginBusiness.trim(),
        email: loginEmail.trim() || undefined,
        preferred_language: loginLang,
      });
      handleQuickSignIn();
    } finally {
      setSigningIn(false);
    }
  }

  function handleNavigate(
    target:
      | 'home'
      | 'calls'
      | 'records'
      | 'analytics'
      | 'projects'
      | 'contacts'
      | 'assistant'
      | 'settings',
    recordFilter: 'all' | 'orders' | 'inquiries' | 'pending' | 'scheduled' = 'all'
  ) {
    setCallSetupState(null);
    setSelectedCallId(null);
    setNotificationsOpen(false);
    if (target !== 'projects') {
      setTargetProjectId(null);
    }
    if (activeCall) {
      setIsCallMinimized(true);
    }
    if (target === 'records') {
      setActiveTab('calls');
      setCallsViewMode('records');
      setCallsFilter(recordFilter);
    } else if (target === 'analytics') {
      setActiveTab('calls');
      setCallsViewMode('analytics');
      setCallsFilter('all');
    } else {
      if (target === 'calls') {
        setCallsViewMode('calls');
        setCallsFilter('all');
      }
      setActiveTab(target);
    }
  }

  if (!authReady || loading) {
    return (
      <div className="min-h-screen bg-[#F4F7FA] dark:bg-slate-950 flex items-center justify-center p-6">
        <div className="text-sm text-slate-600 dark:text-slate-300">Loading VyaparVoice...</div>
      </div>
    );
  }

  if (!workspace || !snapData) {
    return (
      <div className="min-h-screen bg-[#F4F7FA] dark:bg-slate-950 flex items-center justify-center p-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 max-w-md text-center space-y-3">
          <p className="text-sm font-medium text-red-700 dark:text-red-300">
            {loadError || 'Unable to connect to VyaparVoice backend.'}
          </p>
          <div className="flex items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleRetryConnection()}
              className="min-h-[44px] px-5 text-xs font-semibold text-white bg-emerald-600 rounded-xl"
            >
              Retry Connection
            </button>
            {fbUser && (
              <button
                type="button"
                onClick={() => void handleGoogleSignOut()}
                className="min-h-[44px] px-4 text-xs font-semibold text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-xl"
              >
                Use Local Mode
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Logged-Out Persona / Account Switcher Screen
  if (isLoggedOut) {
    const accounts =
      workspace.available_users && workspace.available_users.length > 0
        ? workspace.available_users
        : [
            {
              id: workspace.active_workspace.id,
              name: workspace.user.name,
              email: workspace.user.email,
              business_name: workspace.user.business_name,
              preferred_language: workspace.user.preferred_language,
              avatar_url: workspace.user.avatar_url,
            },
          ];

    return (
      <div className="min-h-[100dvh] bg-[#F4F7FA] dark:bg-slate-950 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 sm:p-7 shadow-xs space-y-6">
          <div className="text-center space-y-2">
            <div className="inline-flex items-center gap-2 justify-center">
              <BrandMark size="md" />
              <span className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
                <span className="text-emerald-700 dark:text-emerald-400">Vyapar</span>Voice
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Speak your language. Run your business. Connect with the world.
            </p>
          </div>

          {authError && (
            <div className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
              {authError}
            </div>
          )}

          {!showSwitchAccount ? (
            <div className="space-y-3">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 px-1">
                Choose Account to Sign In
              </p>

              <div className="space-y-2.5">
                {accounts.map((acc) => {
                  const initial = (acc.name[0] || 'U').toUpperCase();
                  const isCurrent = acc.id === workspace.active_workspace.id;
                  return (
                    <div
                      key={acc.id}
                      className={`rounded-2xl p-3.5 border transition-colors space-y-3 ${
                        isCurrent
                          ? 'bg-emerald-50/60 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800'
                          : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <div className="w-11 h-11 rounded-full bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 font-bold text-base flex items-center justify-center shrink-0">
                          {initial}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                              {acc.name}
                            </p>
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 shrink-0">
                              {getLanguageLabel(acc.preferred_language)}
                            </span>
                          </div>
                          <p className="text-xs text-emerald-700 dark:text-emerald-400 font-medium truncate">
                            {acc.business_name}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {acc.email}
                          </p>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleSelectAccount(acc.id)}
                        className="w-full h-11 rounded-xl bg-gradient-to-r from-[#10B981] to-[#0D9488] hover:from-[#059669] hover:to-[#0F766E] text-white font-semibold text-xs inline-flex items-center justify-center gap-2 shadow-xs"
                      >
                        <LogIn className="w-4 h-4" />
                        Sign in as {acc.name}
                      </button>
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setShowSwitchAccount(true)}
                className="w-full h-11 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-semibold text-xs inline-flex items-center justify-center gap-1.5"
              >
                <UserPlus className="w-4 h-4" />
                Sign in with another profile
              </button>

              {!fbUser ? (
                <button
                  type="button"
                  disabled={authBusy}
                  onClick={() => void handleGoogleSignIn()}
                  className="w-full h-10 rounded-xl text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 font-semibold text-xs inline-flex items-center justify-center gap-1.5"
                >
                  <Cloud className="w-3.5 h-3.5" />
                  {authBusy ? 'Connecting Google...' : 'Sign in with Google for Cloud Sync'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleGoogleSignOut()}
                  className="w-full h-10 rounded-xl text-slate-500 dark:text-slate-400 hover:text-red-600 dark:hover:text-red-400 font-medium text-xs inline-flex items-center justify-center gap-1.5"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Disconnect Google ({fbUser.email || 'Local Mode'})
                </button>
              )}
            </div>
          ) : (
            <form onSubmit={handleSwitchAccountSignIn} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Full Name
                </label>
                <input
                  type="text"
                  required
                  value={loginName}
                  onChange={(e) => setLoginName(e.target.value)}
                  placeholder="Your name"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Business Name
                </label>
                <input
                  type="text"
                  required
                  value={loginBusiness}
                  onChange={(e) => setLoginBusiness(e.target.value)}
                  placeholder="Your shop or company"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Email (optional)
                </label>
                <input
                  type="email"
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  placeholder="name@business.in"
                  className="w-full min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Your Language
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {LANGUAGES.map((l) => (
                    <button
                      key={l.code}
                      type="button"
                      onClick={() => setLoginLang(l.code)}
                      className={`min-h-[40px] rounded-xl border text-xs font-semibold ${
                        loginLang === l.code
                          ? 'bg-emerald-600 border-emerald-600 text-white'
                          : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      {l.name}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setShowSwitchAccount(false)}
                  className="h-11 rounded-2xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200"
                >
                  Back
                </button>
                <button
                  type="submit"
                  disabled={signingIn}
                  className="h-11 rounded-2xl bg-gradient-to-r from-[#10B981] to-[#0D9488] text-white text-xs font-semibold"
                >
                  {signingIn ? 'Signing in...' : 'Sign In'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    );
  }

  const pendingCount = workspace.summaries.filter(
    (s) => s.approval_status === 'AI Draft' || s.approval_status === 'Under Review'
  ).length;
  const openTasksCount = workspace.action_items.filter((a) => a.status === 'Open').length;
  const activeCallsCount = workspace.calls.filter((c) => c.call_status === 'active').length;
  const scheduledCallsCount = workspace.calls.filter((c) => c.call_status === 'scheduled').length;
  const unreadTradeNotifCount = (workspace.notifications ?? []).filter((n) => !n.read).length;
  const notificationCount =
    unreadTradeNotifCount + pendingCount + openTasksCount + activeCallsCount + scheduledCallsCount;

  const isViewingLiveCall = Boolean(activeCall && !isCallMinimized);
  const highlightedBottomTab =
    isViewingLiveCall || callSetupState || activeTab === 'settings' ? null : activeTab;

  return (
    <div className="h-[100dvh] bg-[#F4F7FA] dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col overflow-hidden">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-3 focus:py-2 focus:rounded-xl focus:bg-emerald-700 focus:text-white focus:text-xs focus:font-semibold"
      >
        Skip to main content
      </a>

      {/* Permanent Non-Overlaying Top App Bar */}
      <header className="h-[52px] shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 sm:px-6 flex items-center justify-between gap-2 relative z-30">
        <button
          type="button"
          onClick={() => handleNavigate('settings')}
          aria-label="Open Profile and Settings"
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <Menu className="w-5 h-5" />
        </button>

        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            handleNavigate('home');
          }}
          className="inline-flex items-center gap-2 whitespace-nowrap shrink-0"
        >
          <BrandMark size="sm" />
          <span className="text-base sm:text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
            <span className="text-emerald-700 dark:text-emerald-400">Vyapar</span>Voice
          </span>
        </a>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => void handleToggleThemeButton()}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => setNotificationsOpen((o) => !o)}
            aria-expanded={notificationsOpen}
            aria-label={`Notifications (${notificationCount} items)`}
            className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors relative ${
              notificationsOpen
                ? 'bg-slate-100 dark:bg-slate-800 text-emerald-700 dark:text-emerald-400'
                : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Bell className="w-5 h-5" />
            {notificationCount > 0 && (
              <span className="absolute top-1.5 right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-white text-[10px] font-bold flex items-center justify-center leading-none">
                {notificationCount > 9 ? '9+' : notificationCount}
              </span>
            )}
          </button>
        </div>
      </header>

      {/* Right-Corner Notification Pop-Up Menu */}
      <NotificationPopover
        open={notificationsOpen}
        userId={workspace.user.id}
        calls={workspace.calls}
        summaries={workspace.summaries}
        actionItems={workspace.action_items}
        notifications={workspace.notifications}
        onClose={handleCloseNotifications}
        onOpenCallSummary={(callId) => {
          setCallSetupState(null);
          setIsCallMinimized(Boolean(activeCall));
          setActiveTab('calls');
          setSelectedCallId(callId);
        }}
        onOpenProject={handleOpenProject}
        onMarkNotificationRead={handleMarkNotificationRead}
        onResumeCall={(call) => {
          setCallSetupState(null);
          setSelectedCallId(null);
          setIsCallMinimized(false);
          setActiveCall({ call, role: 'caller', initialTranscripts: [] });
        }}
        onStartScheduledCall={handleStartScheduledCall}
        onToggleActionItem={handleToggleActionItem}
        onViewAllPending={() => handleNavigate('records', 'pending')}
      />

      {/* Non-Overlaying Minimized Live Call Bar */}
      {activeCall && isCallMinimized && (
        <button
          type="button"
          onClick={() => {
            setCallSetupState(null);
            setSelectedCallId(null);
            setIsCallMinimized(false);
          }}
          className="shrink-0 w-full bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2 text-xs font-semibold flex items-center justify-between gap-2 transition-colors"
        >
          <span className="inline-flex items-center gap-2 truncate">
            <Phone className="w-3.5 h-3.5 shrink-0" />
            Live call with {getCallPartnerName(activeCall.call, workspace.user.id)}
          </span>
          <span className="underline shrink-0">Return to call</span>
        </button>
      )}

      {/* Main Content Viewport */}
      <main
        id="main-content"
        tabIndex={-1}
        className={`flex-1 min-h-0 px-4 focus:outline-none ${
          isViewingLiveCall ||
          (!callSetupState && !selectedCallId && activeTab === 'assistant')
            ? 'py-3 overflow-hidden'
            : 'touch-scroll py-4 sm:py-5 pb-6'
        }`}
      >
        {isViewingLiveCall && activeCall ? (
          <ActiveCallView
            call={activeCall.call}
            user={workspace.user}
            actor={workspace.active_member}
            role={activeCall.role}
            initialTranscripts={activeCall.initialTranscripts}
            onCallEnded={handleCallEnded}
          />
        ) : callSetupState ? (
          <StartCallFlow
            contacts={workspace.contacts}
            projects={workspace.projects}
            defaultLanguage={workspace.user.preferred_language}
            defaultConsent={workspace.user.preferences?.default_consent ?? true}
            initialContact={callSetupState.contact}
            initialStep={callSetupState.step}
            onCancel={() => setCallSetupState(null)}
            onConnectedCall={handleStartCall}
            onJoinRoom={joinRoomByCode}
          />
        ) : selectedCallId ? (
          <CallDetailSummaryView
            callId={selectedCallId}
            snapshot={snapData}
            workspaceId={workspace.active_workspace.id}
            projects={workspace.projects}
            templates={workspace.templates}
            user={workspace.user}
            actor={workspace.active_member}
            activeRole={workspace.active_member.role}
            onBack={() => setSelectedCallId(null)}
            onWorkspaceRefresh={refreshWorkspace}
          />
        ) : activeTab === 'settings' ? (
          <SettingsView
            key={workspace.user.id}
            user={workspace.user}
            workspaces={workspace.workspaces}
            activeWorkspace={workspace.active_workspace}
            teamMembers={workspace.team_members}
            activeMember={workspace.active_member}
            templates={workspace.templates}
            auditLogs={workspace.audit_logs}
            usageMetrics={workspace.usage_metrics}
            rateLimit={workspace.rate_limit}
            callsCount={workspace.calls.length}
            recordsCount={workspace.records.length}
            pendingCount={pendingCount}
            onBack={() => handleNavigate('home')}
            onUpdateProfile={handleUpdateProfile}
            onSelectWorkspace={handleSelectWorkspace}
            onSelectMember={handleSelectMember}
            onWorkspaceRefresh={refreshWorkspace}
            onNavigate={(tab) => handleNavigate(tab)}
            onLogout={handleLogout}
            aiKeyConfigured={aiKeyConfigured}
            isCloudSynced={Boolean(fbUser)}
            cloudUserEmail={fbUser?.email ?? null}
            onGoogleSignIn={handleGoogleSignIn}
            onGoogleSignOut={handleGoogleSignOut}
          />
        ) : activeTab === 'home' ? (
          <HomeView
            user={workspace.user}
            calls={workspace.calls}
            summaries={workspace.summaries}
            records={workspace.records}
            actionItems={workspace.action_items}
            notifications={workspace.notifications}
            onStartVoiceCall={() => setCallSetupState({ step: 'voice', contact: null })}
            onStartScheduledCall={handleStartScheduledCall}
            onNavigate={handleNavigate}
            onOpenProject={handleOpenProject}
            onSelectCall={(id) => {
              setActiveTab('calls');
              setSelectedCallId(id);
            }}
            onToggleActionItem={handleToggleActionItem}
          />
        ) : activeTab === 'calls' ? (
          <CallsView
            mode={callsViewMode}
            initialFilter={callsFilter}
            calls={workspace.calls}
            summaries={workspace.summaries}
            records={workspace.records}
            templates={workspace.templates}
            user={workspace.user}
            workspaceId={workspace.active_workspace.id}
            actor={workspace.active_member}
            activeRole={workspace.active_member.role}
            onSelectCall={(id) => setSelectedCallId(id)}
            onResumeCall={(call) => {
              setIsCallMinimized(false);
              setActiveCall({ call, role: 'caller', initialTranscripts: [] });
            }}
            onStartScheduledCall={handleStartScheduledCall}
            onSwitchMode={setCallsViewMode}
            onWorkspaceRefresh={refreshWorkspace}
          />
        ) : activeTab === 'projects' ? (
          <ProjectsView
            projects={workspace.projects}
            calls={workspace.calls}
            records={workspace.records}
            actionItems={workspace.action_items}
            projectCallLinks={workspace.project_call_links}
            templates={workspace.templates}
            user={workspace.user}
            userId={workspace.user.id}
            workspaceId={workspace.active_workspace.id}
            actor={workspace.active_member}
            snapshot={snapData}
            initialSelectedProjectId={targetProjectId}
            activeRole={workspace.active_member.role}
            onSelectCall={(id) => {
              setActiveTab('calls');
              setSelectedCallId(id);
            }}
            onWorkspaceRefresh={refreshWorkspace}
          />
        ) : activeTab === 'contacts' ? (
          <ContactsView
            contacts={workspace.contacts}
            workspaceId={workspace.active_workspace.id}
            user={workspace.user}
            actor={workspace.active_member}
            allWorkspaces={snapData.workspaces}
            activeRole={workspace.active_member.role}
            onCallContact={(contact) =>
              setCallSetupState({ step: 'confirm', contact })
            }
            onWorkspaceRefresh={refreshWorkspace}
          />
        ) : (
          <AssistantView
            user={workspace.user}
            workspaceId={workspace.active_workspace.id}
            actor={workspace.active_member}
            contacts={workspace.contacts}
            projects={workspace.projects}
            calls={workspace.calls}
            summaries={workspace.summaries}
            records={workspace.records}
            actionItems={workspace.action_items}
            messages={assistantMessages}
            aiKeyConfigured={aiKeyConfigured}
            onMessagesChange={setAssistantMessages}
          />
        )}
      </main>

      <OfflineIndicator />

      {/* Permanently Placed Non-Overlaying Bottom Navigation */}
      <nav
        aria-label="Bottom navigation"
        className="shrink-0 h-14 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 px-2"
      >
        <div className="max-w-2xl mx-auto h-full grid grid-cols-5 items-center">
          {BOTTOM_TABS.map((item) => {
            const Icon = item.icon;
            const isActive = highlightedBottomTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                onClick={() => handleNavigate(item.id)}
                className={`min-h-[44px] flex flex-col items-center justify-center transition-colors ${
                  isActive
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Icon className={`w-5 h-5 ${isActive ? 'stroke-[2.25]' : 'stroke-[1.75]'}`} />
                <span className="text-[10px] font-semibold tracking-tight mt-0.5">
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
