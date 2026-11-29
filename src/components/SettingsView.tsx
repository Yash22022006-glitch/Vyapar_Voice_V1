import { useState, type FormEvent } from 'react';
import {
  Activity,
  ArrowLeft,
  Bell,
  BellRing,
  Building2,
  Check,
  ChevronRight,
  Cloud,
  Database,
  Download,
  FileText,
  Globe,
  HelpCircle,
  History,
  Info,
  Languages,
  LogIn,
  LogOut,
  Mic,
  Moon,
  Pencil,
  Plus,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import type {
  AuditLogEntry,
  DocumentTemplate,
  RateLimitSnapshot,
  SupportedLanguage,
  TeamMember,
  UsageMetrics,
  UserPreferences,
  UserRole,
  WorkspaceOrg,
} from '../types';
import type { UserProfile } from '../types';
import { LANGUAGES, formatDateTime, getLanguageLabel } from '../lib/format';
import {
  addTeamMemberFs,
  createTemplateFs,
  createWorkspaceFs,
  deleteTeamMemberFs,
  deleteTemplateFs,
  setDefaultTemplateFs,
  updateTeamMemberFs,
} from '../lib/firestoreStore';
import { exportAuditLogsToCsv } from '../lib/exportUtils';
import {
  getNotificationPermission,
  requestNotificationPermission,
  sendLocalPushNotification,
} from '../lib/notifications';
import { PWAInstallButton } from './PWAInstallButton';

interface SettingsViewProps {
  user: UserProfile;
  workspaces: WorkspaceOrg[];
  activeWorkspace: WorkspaceOrg;
  teamMembers: TeamMember[];
  activeMember: TeamMember;
  templates: DocumentTemplate[];
  auditLogs: AuditLogEntry[];
  usageMetrics: UsageMetrics;
  rateLimit: RateLimitSnapshot;
  callsCount: number;
  recordsCount: number;
  pendingCount: number;
  onBack: () => void;
  onUpdateProfile: (patch: {
    name?: string;
    business_name?: string;
    email?: string;
    phone?: string;
    preferred_language?: SupportedLanguage;
    preferences?: Partial<UserPreferences>;
  }) => Promise<void>;
  onSelectWorkspace: (workspaceId: string) => void;
  onSelectMember: (memberId: string) => void;
  onWorkspaceRefresh: () => Promise<void>;
  onNavigate: (tab: 'records' | 'projects' | 'analytics') => void;
  onLogout: () => void;
  aiKeyConfigured?: boolean;
  isCloudSynced?: boolean;
  cloudUserEmail?: string | null;
  onGoogleSignIn?: () => Promise<void>;
  onGoogleSignOut?: () => Promise<void>;
}

const ROLES: UserRole[] = ['Owner', 'Manager', 'Operator', 'Viewer'];

export function SettingsView({
  user,
  workspaces,
  activeWorkspace,
  teamMembers,
  activeMember,
  templates,
  auditLogs,
  usageMetrics,
  rateLimit,
  callsCount,
  recordsCount,
  pendingCount,
  onBack,
  onUpdateProfile,
  onSelectWorkspace,
  onSelectMember,
  onWorkspaceRefresh,
  onNavigate,
  onLogout,
  aiKeyConfigured = true,
  isCloudSynced = false,
  cloudUserEmail = null,
  onGoogleSignIn,
  onGoogleSignOut,
}: SettingsViewProps) {
  const [editingProfile, setEditingProfile] = useState<boolean>(false);
  const [nameDraft, setNameDraft] = useState<string>(user.name);
  const [businessDraft, setBusinessDraft] = useState<string>(user.business_name);
  const [emailDraft, setEmailDraft] = useState<string>(user.email);
  const [phoneDraft, setPhoneDraft] = useState<string>(user.phone ?? '');
  const [savingProfile, setSavingProfile] = useState<boolean>(false);
  const [avatarFailed, setAvatarFailed] = useState<boolean>(false);

  const [expanded, setExpanded] = useState<
    | 'language'
    | 'notifications'
    | 'team'
    | 'templates'
    | 'usage'
    | 'audit'
    | 'help'
    | 'about'
    | null
  >(null);
  const [confirmLogout, setConfirmLogout] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string>('');
  const [pushPerm, setPushPerm] = useState(getNotificationPermission());

  // New Workspace form
  const [showNewWs, setShowNewWs] = useState<boolean>(false);
  const [wsName, setWsName] = useState<string>('');
  const [wsGst, setWsGst] = useState<string>('');
  const [wsType, setWsType] = useState<string>('Wholesale Trade');

  // Invite Member form
  const [showInvite, setShowInvite] = useState<boolean>(false);
  const [invName, setInvName] = useState<string>('');
  const [invEmail, setInvEmail] = useState<string>('');
  const [invRole, setInvRole] = useState<UserRole>('Operator');
  const [invLang, setInvLang] = useState<SupportedLanguage>('hi');

  // Template form
  const [showNewTpl, setShowNewTpl] = useState<boolean>(false);
  const [tplName, setTplName] = useState<string>('');
  const [tplType, setTplType] = useState<DocumentTemplate['doc_type']>('Invoice');
  const [tplHeader, setTplHeader] = useState<string>(activeWorkspace.name);
  const [tplGst, setTplGst] = useState<string>(activeWorkspace.gst_number);
  const [tplTaxRate, setTplTaxRate] = useState<string>('5');
  const [tplShowTax, setTplShowTax] = useState<boolean>(true);
  const [tplTerms, setTplTerms] = useState<string>('Payment due within 15 days.');

  // Audit Log search
  const [auditQuery, setAuditQuery] = useState<string>('');

  const prefs: UserPreferences = {
    preserve_numbers: user.preferences?.preserve_numbers ?? true,
    auto_speak: user.preferences?.auto_speak ?? true,
    default_consent: user.preferences?.default_consent ?? true,
    approval_reminders: user.preferences?.approval_reminders ?? true,
    theme: user.preferences?.theme ?? 'light',
    push_notifications: user.preferences?.push_notifications ?? false,
  };

  const initials = user.name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');

  function openEditProfile() {
    setNameDraft(user.name);
    setBusinessDraft(user.business_name);
    setEmailDraft(user.email);
    setPhoneDraft(user.phone ?? '');
    setEditingProfile(true);
  }

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    if (!nameDraft.trim() || !businessDraft.trim()) return;
    setSavingProfile(true);
    try {
      await onUpdateProfile({
        name: nameDraft.trim(),
        business_name: businessDraft.trim(),
        email: emailDraft.trim(),
        phone: phoneDraft.trim(),
      });
      setEditingProfile(false);
    } finally {
      setSavingProfile(false);
    }
  }

  async function toggleBooleanPreference(
    key: 'preserve_numbers' | 'auto_speak' | 'default_consent' | 'approval_reminders' | 'push_notifications'
  ) {
    await onUpdateProfile({
      preferences: {
        ...prefs,
        [key]: !prefs[key],
      },
    });
  }

  async function toggleTheme() {
    const nextTheme = prefs.theme === 'dark' ? 'light' : 'dark';
    await onUpdateProfile({
      preferences: {
        ...prefs,
        theme: nextTheme,
      },
    });
  }

  async function handleEnablePush() {
    const res = await requestNotificationPermission();
    setPushPerm(res);
    if (res === 'granted') {
      await onUpdateProfile({ preferences: { ...prefs, push_notifications: true } });
      await sendLocalPushNotification(
        'VyaparVoice Push Alerts Ready',
        'Scheduled call reminders and approval updates are active.',
        'vv-test-push'
      );
    }
  }

  async function handleCreateWorkspace(e: FormEvent) {
    e.preventDefault();
    if (!wsName.trim()) return;
    setActionError('');
    try {
      const newWsId = await createWorkspaceFs(user, activeMember, {
        name: wsName.trim(),
        gst_number: wsGst.trim(),
        business_type: wsType,
      });
      setWsName('');
      setWsGst('');
      setShowNewWs(false);
      await onWorkspaceRefresh();
      onSelectWorkspace(newWsId);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not create workspace.');
    }
  }

  async function handleInviteMember(e: FormEvent) {
    e.preventDefault();
    if (!invName.trim() || !invEmail.trim()) return;
    setActionError('');
    try {
      await addTeamMemberFs(activeWorkspace.id, activeMember, {
        name: invName.trim(),
        email: invEmail.trim(),
        role: invRole,
        preferred_language: invLang,
      });
      setInvName('');
      setInvEmail('');
      setShowInvite(false);
      await onWorkspaceRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not add team member.');
    }
  }

  async function handleChangeMemberRole(memberId: string, role: UserRole) {
    setActionError('');
    try {
      await updateTeamMemberFs(activeWorkspace.id, activeMember, memberId, { role });
      await onWorkspaceRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not update role.');
    }
  }

  async function handleRemoveMember(memberId: string) {
    setActionError('');
    try {
      await deleteTeamMemberFs(activeWorkspace.id, activeMember, memberId);
      await onWorkspaceRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not remove member.');
    }
  }

  async function handleCreateTemplate(e: FormEvent) {
    e.preventDefault();
    if (!tplName.trim()) return;
    setActionError('');
    try {
      await createTemplateFs(activeWorkspace, activeMember, templates, {
        name: tplName.trim(),
        doc_type: tplType,
        company_header: tplHeader.trim() || activeWorkspace.name,
        tax_id_gst: tplGst.trim(),
        show_tax_column: tplShowTax,
        tax_rate_percent: Number(tplTaxRate) || 0,
        terms_and_conditions: tplTerms.trim(),
        is_default: templates.length === 0,
      });
      setTplName('');
      setShowNewTpl(false);
      await onWorkspaceRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not create template.');
    }
  }

  async function handleSetDefaultTemplate(tplId: string) {
    setActionError('');
    try {
      await setDefaultTemplateFs(activeWorkspace.id, activeMember, templates, tplId);
      await onWorkspaceRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not set default template.');
    }
  }

  async function handleDeleteTemplate(tplId: string) {
    setActionError('');
    try {
      await deleteTemplateFs(activeWorkspace.id, activeMember, tplId);
      await onWorkspaceRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not delete template.');
    }
  }

  const filteredAuditLogs = auditQuery.trim()
    ? auditLogs.filter(
        (l) =>
          l.action.toLowerCase().includes(auditQuery.trim().toLowerCase()) ||
          l.actor_name.toLowerCase().includes(auditQuery.trim().toLowerCase()) ||
          l.details.toLowerCase().includes(auditQuery.trim().toLowerCase())
      )
    : auditLogs;

  return (
    <div className="max-w-2xl mx-auto space-y-4">
      <button
        type="button"
        onClick={onBack}
        className="min-h-[44px] inline-flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100"
      >
        <ArrowLeft className="w-4 h-4" />
        Settings &amp; Profile
      </button>

      {actionError && (
        <div
          role="alert"
          className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-2xl px-4 py-3"
        >
          {actionError}
        </div>
      )}

      {/* User Profile Section */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
        {!editingProfile ? (
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0">
              {user.avatar_url && !avatarFailed ? (
                <img
                  src={user.avatar_url}
                  alt={user.name}
                  referrerPolicy="no-referrer"
                  onError={() => setAvatarFailed(true)}
                  className="w-14 h-14 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                />
              ) : (
                <div className="w-14 h-14 rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-bold text-base flex items-center justify-center border border-emerald-200 dark:border-emerald-800 shrink-0">
                  {initials || 'U'}
                </div>
              )}

              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100 truncate">
                    {user.name}
                  </h2>
                  <span className="px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold shrink-0">
                    {activeMember.role}
                  </span>
                </div>
                <p className="text-xs sm:text-sm font-medium text-emerald-700 dark:text-emerald-400 truncate">
                  {activeWorkspace.name || user.business_name}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  {user.email}
                  {user.phone ? ` · ${user.phone}` : ''}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={openEditProfile}
              className="min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 shrink-0"
            >
              <Pencil className="w-3.5 h-3.5" />
              Edit
            </button>
          </div>
        ) : (
          <form onSubmit={handleSaveProfile} className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Edit User Profile
              </h3>
              <button
                type="button"
                onClick={() => setEditingProfile(false)}
                className="text-xs font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
              >
                Cancel
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Full Name
                </label>
                <input
                  type="text"
                  required
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-600"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Business Name
                </label>
                <input
                  type="text"
                  required
                  value={businessDraft}
                  onChange={(e) => setBusinessDraft(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-600"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Email Address
                </label>
                <input
                  type="email"
                  required
                  value={emailDraft}
                  onChange={(e) => setEmailDraft(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-600"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Phone Number
                </label>
                <input
                  type="text"
                  value={phoneDraft}
                  onChange={(e) => setPhoneDraft(e.target.value)}
                  placeholder="+91 98400 12345"
                  className="w-full min-h-[42px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-600"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditingProfile(false)}
                className="min-h-[40px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingProfile}
                className="min-h-[40px] px-4 rounded-xl bg-gradient-to-r from-[#10B981] to-[#0D9488] text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Check className="w-3.5 h-3.5" />
                {savingProfile ? 'Saving...' : 'Save Profile'}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Primary Account & Call Preferences + Appearance + PWA */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden shadow-xs">
        <div>
          <button
            type="button"
            onClick={() => setExpanded(expanded === 'language' ? null : 'language')}
            className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70"
          >
            <div className="flex items-center gap-3.5">
              <Globe className="w-5 h-5 text-slate-600 dark:text-slate-300 shrink-0" />
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Preferred Language
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Speaking in {getLanguageLabel(user.preferred_language, true)}
                </p>
              </div>
            </div>
            <ChevronRight
              className={`w-4 h-4 text-slate-400 transition-transform ${
                expanded === 'language' ? 'rotate-90' : ''
              }`}
            />
          </button>

          {expanded === 'language' && (
            <div className="px-4 pb-4 pt-1 space-y-2 bg-slate-50/70 dark:bg-slate-800/50">
              {LANGUAGES.map((lang) => {
                const active = user.preferred_language === lang.code;
                return (
                  <button
                    key={lang.code}
                    type="button"
                    onClick={() => void onUpdateProfile({ preferred_language: lang.code })}
                    className={`w-full min-h-[44px] px-3.5 rounded-xl border text-left text-xs font-semibold flex items-center justify-between ${
                      active
                        ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-500 text-emerald-900 dark:text-emerald-200'
                        : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <span>
                      {lang.name} ({lang.nativeName})
                    </span>
                    {active && <span className="text-emerald-700 dark:text-emerald-400">Selected</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Dark Mode Toggle */}
        <button
          type="button"
          onClick={() => void toggleTheme()}
          aria-pressed={prefs.theme === 'dark'}
          className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70"
        >
          <div className="flex items-center gap-3.5">
            {prefs.theme === 'dark' ? (
              <Moon className="w-5 h-5 text-emerald-400 shrink-0" />
            ) : (
              <Sun className="w-5 h-5 text-slate-600 shrink-0" />
            )}
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Appearance
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {prefs.theme === 'dark' ? 'Dark theme enabled' : 'Light theme enabled'}
              </p>
            </div>
          </div>
          <span
            className={`text-xs font-semibold shrink-0 ${
              prefs.theme === 'dark' ? 'text-emerald-400' : 'text-slate-500'
            }`}
          >
            {prefs.theme === 'dark' ? 'Dark' : 'Light'}
          </span>
        </button>

        {/* Install PWA Row */}
        <div className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3.5">
            <Smartphone className="w-5 h-5 text-slate-600 dark:text-slate-300 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Install App (PWA)
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Offline-ready mobile &amp; desktop app
              </p>
            </div>
          </div>
          <PWAInstallButton />
        </div>

        <button
          type="button"
          onClick={() => void toggleBooleanPreference('preserve_numbers')}
          className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70"
        >
          <div className="flex items-center gap-3.5">
            <Languages className="w-5 h-5 text-slate-600 dark:text-slate-300 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">Translation</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Preserve exact prices, quantities &amp; dates
              </p>
            </div>
          </div>
          <span
            className={`text-xs font-semibold shrink-0 ${
              prefs.preserve_numbers
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-slate-400'
            }`}
          >
            {prefs.preserve_numbers ? 'On' : 'Off'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => void toggleBooleanPreference('auto_speak')}
          className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70"
        >
          <div className="flex items-center gap-3.5">
            <Mic className="w-5 h-5 text-slate-600 dark:text-slate-300 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Voice &amp; Speech
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Automatic translated voice playback during calls
              </p>
            </div>
          </div>
          <span
            className={`text-xs font-semibold shrink-0 ${
              prefs.auto_speak ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-400'
            }`}
          >
            {prefs.auto_speak ? 'On' : 'Off'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => void toggleBooleanPreference('default_consent')}
          className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70"
        >
          <div className="flex items-center gap-3.5">
            <ShieldCheck className="w-5 h-5 text-slate-600 dark:text-slate-300 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Transcripts &amp; Privacy
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Save call transcripts, recordings, and draft AI summaries
              </p>
            </div>
          </div>
          <span
            className={`text-xs font-semibold shrink-0 ${
              prefs.default_consent ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-400'
            }`}
          >
            {prefs.default_consent ? 'On' : 'Off'}
          </span>
        </button>

        {/* Notifications & Push */}
        <div>
          <button
            type="button"
            onClick={() => setExpanded(expanded === 'notifications' ? null : 'notifications')}
            className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70"
          >
            <div className="flex items-center gap-3.5">
              <Bell className="w-5 h-5 text-slate-600 dark:text-slate-300 shrink-0" />
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Notifications &amp; Push Alerts
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {pendingCount > 0
                    ? `${pendingCount} summaries awaiting approval`
                    : 'Scheduled call reminders & approvals'}
                </p>
              </div>
            </div>
            <ChevronRight
              className={`w-4 h-4 text-slate-400 transition-transform ${
                expanded === 'notifications' ? 'rotate-90' : ''
              }`}
            />
          </button>

          {expanded === 'notifications' && (
            <div className="px-4 pb-4 pt-2 space-y-2.5 bg-slate-50/70 dark:bg-slate-800/50 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-700 dark:text-slate-200 font-medium">
                  Browser Push Permission:{' '}
                  <strong className="uppercase">{pushPerm}</strong>
                </span>
                {pushPerm === 'granted' ? (
                  <button
                    type="button"
                    onClick={() =>
                      void sendLocalPushNotification(
                        'VyaparVoice Test Alert',
                        'Your scheduled call & trade reminders are working.',
                        'vv-manual-test'
                      )
                    }
                    className="min-h-[34px] px-3 rounded-xl bg-emerald-600 text-white font-semibold inline-flex items-center gap-1"
                  >
                    <BellRing className="w-3.5 h-3.5" />
                    Test Alert
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleEnablePush()}
                    className="min-h-[34px] px-3 rounded-xl bg-emerald-600 text-white font-semibold"
                  >
                    Enable Push
                  </button>
                )}
              </div>

              <div className="flex items-center justify-between pt-1">
                <span className="text-slate-600 dark:text-slate-300">
                  Approval Reminders
                </span>
                <button
                  type="button"
                  onClick={() => void toggleBooleanPreference('approval_reminders')}
                  className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-semibold text-emerald-700 dark:text-emerald-400"
                >
                  {prefs.approval_reminders ? 'On' : 'Off'}
                </button>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => onNavigate('analytics')}
          className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70"
        >
          <div className="flex items-center gap-3.5">
            <Database className="w-5 h-5 text-slate-600 dark:text-slate-300 shrink-0" />
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Data, Storage &amp; CRM Analytics
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                {callsCount} calls · {recordsCount} business records
              </p>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
        </button>
      </div>

      {/* Organization, RBAC Team, Templates, Usage & Audit Log */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden shadow-xs">
        {/* Team & Workspaces */}
        <div>
          <button
            type="button"
            onClick={() => setExpanded(expanded === 'team' ? null : 'team')}
            className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70"
          >
            <div className="flex items-center gap-3.5">
              <Users className="w-5 h-5 text-slate-600 dark:text-slate-300 shrink-0" />
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Team &amp; Workspaces (RBAC)
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {activeWorkspace.name} · Acting as {activeMember.name} ({activeMember.role})
                </p>
              </div>
            </div>
            <ChevronRight
              className={`w-4 h-4 text-slate-400 transition-transform ${
                expanded === 'team' ? 'rotate-90' : ''
              }`}
            />
          </button>

          {expanded === 'team' && (
            <div className="px-4 pb-4 pt-2 space-y-3 bg-slate-50/70 dark:bg-slate-800/50 text-xs">
              {/* Workspace Switcher */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1">
                    <Building2 className="w-3.5 h-3.5" /> Active Workspace
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowNewWs((s) => !s)}
                    className="text-emerald-700 dark:text-emerald-400 font-semibold inline-flex items-center gap-0.5"
                  >
                    <Plus className="w-3.5 h-3.5" /> New
                  </button>
                </div>

                <select
                  aria-label="Select active workspace"
                  value={activeWorkspace.id}
                  onChange={(e) => onSelectWorkspace(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-800 dark:text-slate-100"
                >
                  {workspaces.map((ws) => (
                    <option key={ws.id} value={ws.id}>
                      {ws.name} ({ws.business_type})
                    </option>
                  ))}
                </select>

                {showNewWs && (
                  <form
                    onSubmit={handleCreateWorkspace}
                    className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 space-y-2"
                  >
                    <input
                      type="text"
                      required
                      value={wsName}
                      onChange={(e) => setWsName(e.target.value)}
                      placeholder="Workspace name (e.g. Madurai Textiles)"
                      className="w-full min-h-[38px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 text-xs"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={wsType}
                        onChange={(e) => setWsType(e.target.value)}
                        placeholder="Business type"
                        className="w-full min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 text-xs"
                      />
                      <input
                        type="text"
                        value={wsGst}
                        onChange={(e) => setWsGst(e.target.value)}
                        placeholder="GSTIN (optional)"
                        className="w-full min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 text-xs font-mono"
                      />
                    </div>
                    <button
                      type="submit"
                      className="w-full min-h-[36px] rounded-lg bg-emerald-600 text-white font-semibold"
                    >
                      Create Workspace
                    </button>
                  </form>
                )}
              </div>

              {/* Active Team Member Role Switcher & Team List */}
              <div className="space-y-2 pt-2 border-t border-slate-200/70 dark:border-slate-700">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    Team Members ({teamMembers.length})
                  </span>
                  {activeMember.role === 'Owner' && (
                    <button
                      type="button"
                      onClick={() => setShowInvite((s) => !s)}
                      className="text-emerald-700 dark:text-emerald-400 font-semibold inline-flex items-center gap-1"
                    >
                      <UserPlus className="w-3.5 h-3.5" /> Invite
                    </button>
                  )}
                </div>

                {showInvite && (
                  <form
                    onSubmit={handleInviteMember}
                    className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 space-y-2"
                  >
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        required
                        value={invName}
                        onChange={(e) => setInvName(e.target.value)}
                        placeholder="Member name"
                        className="min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 text-xs"
                      />
                      <input
                        type="email"
                        required
                        value={invEmail}
                        onChange={(e) => setInvEmail(e.target.value)}
                        placeholder="Email"
                        className="min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 text-xs"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <select
                        aria-label="Invited member role"
                        value={invRole}
                        onChange={(e) => setInvRole(e.target.value as UserRole)}
                        className="min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 text-xs"
                      >
                        {ROLES.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="Invited member language"
                        value={invLang}
                        onChange={(e) => setInvLang(e.target.value as SupportedLanguage)}
                        className="min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 text-xs"
                      >
                        {LANGUAGES.map((l) => (
                          <option key={l.code} value={l.code}>
                            {l.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      type="submit"
                      className="w-full min-h-[36px] rounded-lg bg-emerald-600 text-white font-semibold"
                    >
                      Add Team Member
                    </button>
                  </form>
                )}

                <div className="space-y-2">
                  {teamMembers.map((mem) => {
                    const isCurrent = mem.id === activeMember.id;
                    return (
                      <div
                        key={mem.id}
                        className={`rounded-xl border p-2.5 flex items-center justify-between gap-2 ${
                          isCurrent
                            ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800'
                            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectMember(mem.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {mem.name}{' '}
                            {isCurrent && (
                              <span className="text-[10px] text-emerald-700 dark:text-emerald-400">
                                (Active)
                              </span>
                            )}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {mem.email} · {getLanguageLabel(mem.preferred_language)}
                          </p>
                        </button>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <select
                            aria-label={`Role for ${mem.name}`}
                            disabled={activeMember.role !== 'Owner'}
                            value={mem.role}
                            onChange={(e) =>
                              void handleChangeMemberRole(mem.id, e.target.value as UserRole)
                            }
                            className="min-h-[32px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 text-[11px] font-semibold disabled:opacity-60"
                          >
                            {ROLES.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>
                          {activeMember.role === 'Owner' && teamMembers.length > 1 && (
                            <button
                              type="button"
                              aria-label={`Remove ${mem.name}`}
                              onClick={() => void handleRemoveMember(mem.id)}
                              className="min-h-[32px] min-w-[32px] rounded-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center justify-center"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Tap any member to switch active role and test RBAC permissions across the app.
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Invoice & PO Templates */}
        <div>
          <button
            type="button"
            onClick={() => setExpanded(expanded === 'templates' ? null : 'templates')}
            className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70"
          >
            <div className="flex items-center gap-3.5">
              <FileText className="w-5 h-5 text-slate-600 dark:text-slate-300 shrink-0" />
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Invoice &amp; PO Templates
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {templates.length} custom document template{templates.length === 1 ? '' : 's'}
                </p>
              </div>
            </div>
            <ChevronRight
              className={`w-4 h-4 text-slate-400 transition-transform ${
                expanded === 'templates' ? 'rotate-90' : ''
              }`}
            />
          </button>

          {expanded === 'templates' && (
            <div className="px-4 pb-4 pt-2 space-y-2.5 bg-slate-50/70 dark:bg-slate-800/50 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  Workspace Templates
                </span>
                {(activeMember.role === 'Owner' || activeMember.role === 'Manager') && (
                  <button
                    type="button"
                    onClick={() => setShowNewTpl((s) => !s)}
                    className="text-emerald-700 dark:text-emerald-400 font-semibold inline-flex items-center gap-0.5"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Template
                  </button>
                )}
              </div>

              {showNewTpl && (
                <form
                  onSubmit={handleCreateTemplate}
                  className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 space-y-2"
                >
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      required
                      value={tplName}
                      onChange={(e) => setTplName(e.target.value)}
                      placeholder="Template name"
                      className="min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 text-xs"
                    />
                    <select
                      aria-label="Document type"
                      value={tplType}
                      onChange={(e) => setTplType(e.target.value as DocumentTemplate['doc_type'])}
                      className="min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 text-xs"
                    >
                      <option value="Invoice">Invoice</option>
                      <option value="Purchase Order">Purchase Order</option>
                      <option value="Quotation">Quotation</option>
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={tplHeader}
                      onChange={(e) => setTplHeader(e.target.value)}
                      placeholder="Company header"
                      className="min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 text-xs"
                    />
                    <input
                      type="text"
                      value={tplGst}
                      onChange={(e) => setTplGst(e.target.value)}
                      placeholder="GSTIN"
                      className="min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 text-xs font-mono"
                    />
                  </div>
                  <div className="flex items-center gap-3">
                    <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
                      <input
                        type="checkbox"
                        checked={tplShowTax}
                        onChange={(e) => setTplShowTax(e.target.checked)}
                      />
                      Include GST %
                    </label>
                    {tplShowTax && (
                      <input
                        type="number"
                        min={0}
                        max={40}
                        value={tplTaxRate}
                        onChange={(e) => setTplTaxRate(e.target.value)}
                        className="w-20 min-h-[32px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 text-xs font-mono"
                      />
                    )}
                  </div>
                  <input
                    type="text"
                    value={tplTerms}
                    onChange={(e) => setTplTerms(e.target.value)}
                    placeholder="Terms & conditions"
                    className="w-full min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 text-xs"
                  />
                  <button
                    type="submit"
                    className="w-full min-h-[36px] rounded-lg bg-emerald-600 text-white font-semibold"
                  >
                    Save Template
                  </button>
                </form>
              )}

              <div className="space-y-2">
                {templates.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {tpl.name}{' '}
                        {tpl.is_default && (
                          <span className="ml-1 px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px]">
                            Default
                          </span>
                        )}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {tpl.doc_type} · {tpl.show_tax_column ? `${tpl.tax_rate_percent}% GST` : 'No tax'}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {!tpl.is_default && (
                        <button
                          type="button"
                          onClick={() => void handleSetDefaultTemplate(tpl.id)}
                          className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200"
                        >
                          Set Default
                        </button>
                      )}
                      {templates.length > 1 && (
                        <button
                          type="button"
                          aria-label={`Delete ${tpl.name}`}
                          onClick={() => void handleDeleteTemplate(tpl.id)}
                          className="min-h-[30px] min-w-[30px] rounded-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center justify-center"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Usage & Rate Limits */}
        <div>
          <button
            type="button"
            onClick={() => setExpanded(expanded === 'usage' ? null : 'usage')}
            className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70"
          >
            <div className="flex items-center gap-3.5">
              <Activity className="w-5 h-5 text-slate-600 dark:text-slate-300 shrink-0" />
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Usage &amp; Rate Limits
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  AI quota {rateLimit.ai_remaining}/{rateLimit.ai_limit} ·{' '}
                  {usageMetrics.ai_translations} translations
                </p>
              </div>
            </div>
            <ChevronRight
              className={`w-4 h-4 text-slate-400 transition-transform ${
                expanded === 'usage' ? 'rotate-90' : ''
              }`}
            />
          </button>

          {expanded === 'usage' && (
            <div className="px-4 pb-4 pt-2 space-y-3 bg-slate-50/70 dark:bg-slate-800/50 text-xs">
              <div className="space-y-1">
                <div className="flex justify-between font-medium text-slate-700 dark:text-slate-200">
                  <span>AI Endpoints Quota (per min)</span>
                  <span className="font-mono tabular-nums">
                    {rateLimit.ai_remaining} / {rateLimit.ai_limit}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                  <div
                    className="h-full bg-emerald-600 rounded-full"
                    style={{
                      width: `${Math.round((rateLimit.ai_remaining / Math.max(1, rateLimit.ai_limit)) * 100)}%`,
                    }}
                  />
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between font-medium text-slate-700 dark:text-slate-200">
                  <span>General API Quota (per min)</span>
                  <span className="font-mono tabular-nums">
                    {rateLimit.general_remaining} / {rateLimit.general_limit}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                  <div
                    className="h-full bg-sky-600 rounded-full"
                    style={{
                      width: `${Math.round((rateLimit.general_remaining / Math.max(1, rateLimit.general_limit)) * 100)}%`,
                    }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 pt-1 font-mono tabular-nums">
                <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-2.5">
                  <p className="text-[10px] font-sans text-slate-500">Translations</p>
                  <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {usageMetrics.ai_translations}
                  </p>
                </div>
                <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-2.5">
                  <p className="text-[10px] font-sans text-slate-500">STT / TTS</p>
                  <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {usageMetrics.stt_requests}/{usageMetrics.tts_requests}
                  </p>
                </div>
                <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-2.5">
                  <p className="text-[10px] font-sans text-slate-500">WebRTC Calls</p>
                  <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {usageMetrics.webrtc_calls}
                  </p>
                </div>
                <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-2.5">
                  <p className="text-[10px] font-sans text-slate-500">Summaries</p>
                  <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {usageMetrics.ai_summaries}
                  </p>
                </div>
                <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-2.5">
                  <p className="text-[10px] font-sans text-slate-500">Batch Runs</p>
                  <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {usageMetrics.batch_translations}
                  </p>
                </div>
                <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-2.5">
                  <p className="text-[10px] font-sans text-slate-500">Rate Limited</p>
                  <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                    {usageMetrics.rate_limited_count}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Audit Log */}
        <div>
          <button
            type="button"
            onClick={() => setExpanded(expanded === 'audit' ? null : 'audit')}
            className="w-full min-h-[64px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70"
          >
            <div className="flex items-center gap-3.5">
              <History className="w-5 h-5 text-slate-600 dark:text-slate-300 shrink-0" />
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Audit Log
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {auditLogs.length} workspace activity event{auditLogs.length === 1 ? '' : 's'}
                </p>
              </div>
            </div>
            <ChevronRight
              className={`w-4 h-4 text-slate-400 transition-transform ${
                expanded === 'audit' ? 'rotate-90' : ''
              }`}
            />
          </button>

          {expanded === 'audit' && (
            <div className="px-4 pb-4 pt-2 space-y-2.5 bg-slate-50/70 dark:bg-slate-800/50 text-xs">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  aria-label="Filter audit logs"
                  value={auditQuery}
                  onChange={(e) => setAuditQuery(e.target.value)}
                  placeholder="Filter by actor, action, or details..."
                  className="flex-1 min-h-[36px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs"
                />
                <button
                  type="button"
                  onClick={() => exportAuditLogsToCsv(filteredAuditLogs)}
                  className="min-h-[36px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 shrink-0"
                >
                  <Download className="w-3.5 h-3.5" /> CSV
                </button>
              </div>

              <div className="max-h-60 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-700 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3">
                {filteredAuditLogs.length === 0 ? (
                  <p className="py-4 text-center text-slate-500">No matching audit entries.</p>
                ) : (
                  filteredAuditLogs.slice(0, 40).map((log) => (
                    <div key={log.id} className="py-2.5 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                          {log.action}
                        </span>
                        <span className="text-[10px] text-slate-400">
                          {formatDateTime(log.timestamp)}
                        </span>
                      </div>
                      <p className="text-slate-800 dark:text-slate-200">{log.details}</p>
                      <p className="text-[10px] text-slate-500">
                        {log.actor_name} ({log.actor_role})
                      </p>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Help & About */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden shadow-xs">
        <div>
          <button
            type="button"
            onClick={() => setExpanded(expanded === 'help' ? null : 'help')}
            className="w-full min-h-[60px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70"
          >
            <div className="flex items-center gap-3.5">
              <HelpCircle className="w-5 h-5 text-slate-600 dark:text-slate-300 shrink-0" />
              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Help &amp; Support
              </span>
            </div>
            <ChevronRight
              className={`w-4 h-4 text-slate-400 transition-transform ${
                expanded === 'help' ? 'rotate-90' : ''
              }`}
            />
          </button>

          {expanded === 'help' && (
            <div className="px-4 py-3 bg-slate-50 dark:bg-slate-800/50 text-xs text-slate-600 dark:text-slate-300 leading-relaxed space-y-1">
              <p>
                1. Tap <span className="font-semibold text-slate-800 dark:text-slate-100">Start a Business Call</span>{' '}
                to pick a contact, enable auto-detect, or schedule a call.
              </p>
              <p>
                2. Share your Room Code for real-time WebRTC P2P audio and live translation.
              </p>
              <p>
                3. Review, edit, and approve AI call summaries, then export GST PDF invoices or CSVs.
              </p>
            </div>
          )}
        </div>

        <div>
          <button
            type="button"
            onClick={() => setExpanded(expanded === 'about' ? null : 'about')}
            className="w-full min-h-[60px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50 dark:hover:bg-slate-800/70"
          >
            <div className="flex items-center gap-3.5">
              <Info className="w-5 h-5 text-slate-600 dark:text-slate-300 shrink-0" />
              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                About VyaparVoice
              </span>
            </div>
            <ChevronRight
              className={`w-4 h-4 text-slate-400 transition-transform ${
                expanded === 'about' ? 'rotate-90' : ''
              }`}
            />
          </button>

          {expanded === 'about' && (
            <div className="px-4 py-3 bg-slate-50 dark:bg-slate-800/50 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              VyaparVoice helps businesses communicate across English, Tamil, and Hindi and turn
              every conversation into an organized, human-approved business record.
            </div>
          )}
        </div>
      </div>

      {/* Cloud Sync & Environment Status */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Cloud
              className={`w-5 h-5 shrink-0 ${
                isCloudSynced ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'
              }`}
            />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {isCloudSynced ? 'Cloud Sync Active (Firestore)' : 'Local Workspace Mode'}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {isCloudSynced
                  ? `Signed in as ${cloudUserEmail || 'Google User'}`
                  : 'Running locally with persistent workspace data — no keys required.'}
              </p>
            </div>
          </div>

          {isCloudSynced && onGoogleSignOut ? (
            <button
              type="button"
              onClick={() => void onGoogleSignOut()}
              className="min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
            >
              Disconnect
            </button>
          ) : onGoogleSignIn ? (
            <button
              type="button"
              onClick={() => void onGoogleSignIn()}
              className="min-h-[38px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
            >
              <LogIn className="w-3.5 h-3.5" />
              Google Sync
            </button>
          ) : null}
        </div>

        <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 text-xs">
          <span className="text-slate-600 dark:text-slate-300 font-medium">
            Gemini Live AI Key
          </span>
          <span
            className={`px-2 py-0.5 rounded-md font-semibold ${
              aiKeyConfigured
                ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                : 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300'
            }`}
          >
            {aiKeyConfigured ? 'Configured' : 'AI key not set'}
          </span>
        </div>
      </div>

      {/* Log Out Action */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
        {!confirmLogout ? (
          <button
            type="button"
            onClick={() => setConfirmLogout(true)}
            className="w-full min-h-[56px] px-4 py-3 flex items-center justify-between gap-3 text-left text-red-600 dark:text-red-400 hover:bg-red-50/70 dark:hover:bg-red-950/30 transition-colors"
          >
            <span className="inline-flex items-center gap-3.5 text-sm font-semibold">
              <LogOut className="w-5 h-5 shrink-0" />
              Log out
            </span>
            <ChevronRight className="w-4 h-4 text-red-400 shrink-0" />
          </button>
        ) : (
          <div className="p-4 flex items-center justify-between gap-3 bg-red-50/50 dark:bg-red-950/30">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Log out of {user.name}?
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Your calls and records stay safely saved.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmLogout(false)}
                className="min-h-[38px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={onLogout}
                className="min-h-[38px] px-3.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
              >
                Log out
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
