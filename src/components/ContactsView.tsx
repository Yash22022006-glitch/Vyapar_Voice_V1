import { useState, type FormEvent } from 'react';
import { Check, Pencil, Phone, Plus, Search, Trash2, X } from 'lucide-react';
import type { Contact, SupportedLanguage, TeamMember, UserProfile, UserRole } from '../types';
import { LANGUAGES, getLanguageLabel } from '../lib/format';
import {
  createContactFs,
  deleteContactFs,
  updateContactFs,
  type FirestoreWorkspaceDoc,
} from '../lib/firestoreStore';

interface ContactsViewProps {
  contacts: Contact[];
  workspaceId: string;
  user: UserProfile;
  actor: TeamMember;
  allWorkspaces: FirestoreWorkspaceDoc[];
  activeRole?: UserRole;
  onCallContact: (contact: Contact) => void;
  onWorkspaceRefresh: () => Promise<void>;
}

const CONTACT_TINTS = [
  'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300',
  'bg-violet-50 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300',
  'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300',
  'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
];

export function ContactsView({
  contacts,
  workspaceId,
  user,
  actor,
  allWorkspaces,
  activeRole = 'Owner',
  onCallContact,
  onWorkspaceRefresh,
}: ContactsViewProps) {
  const [query, setQuery] = useState<string>('');
  const [showAdd, setShowAdd] = useState<boolean>(false);
  const [name, setName] = useState<string>('');
  const [phone, setPhone] = useState<string>('');
  const [business, setBusiness] = useState<string>('');
  const [language, setLanguage] = useState<SupportedLanguage>('hi');
  const [saving, setSaving] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState<string>('');
  const [editPhone, setEditPhone] = useState<string>('');
  const [editBusiness, setEditBusiness] = useState<string>('');
  const [editLanguage, setEditLanguage] = useState<SupportedLanguage>('hi');
  const [failedAvatars, setFailedAvatars] = useState<Record<string, boolean>>({});

  const canMutate = activeRole !== 'Viewer';
  const canDelete = activeRole === 'Owner' || activeRole === 'Manager';

  const q = query.trim().toLowerCase();
  const filtered = q
    ? contacts.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.phone_number.toLowerCase().includes(q) ||
          c.business_name.toLowerCase().includes(q)
      )
    : contacts;

  async function handleAddContact(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || !phone.trim()) return;
    setSaving(true);
    setErrorMsg('');
    try {
      await createContactFs(workspaceId, user, actor, allWorkspaces, {
        name,
        phone_number: phone,
        business_name: business,
        preferred_language: language,
      });
      setName('');
      setPhone('');
      setBusiness('');
      setShowAdd(false);
      await onWorkspaceRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not add contact.');
    } finally {
      setSaving(false);
    }
  }

  function startEdit(contact: Contact) {
    setEditingId(contact.id);
    setEditName(contact.name);
    setEditPhone(contact.phone_number);
    setEditBusiness(contact.business_name);
    setEditLanguage(contact.preferred_language);
  }

  async function handleSaveEdit(e: FormEvent) {
    e.preventDefault();
    if (!editingId || !editName.trim() || !editPhone.trim()) return;
    setSaving(true);
    setErrorMsg('');
    try {
      await updateContactFs(workspaceId, actor, editingId, {
        name: editName.trim(),
        phone_number: editPhone.trim(),
        business_name: editBusiness.trim(),
        preferred_language: editLanguage,
      });
      setEditingId(null);
      await onWorkspaceRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update contact.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(contact: Contact) {
    setErrorMsg('');
    try {
      await deleteContactFs(workspaceId, actor, contact.id, contact.name);
      await onWorkspaceRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not delete contact.');
    }
  }

  return (
    <div className="max-w-2xl mx-auto space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">Contacts</h2>
        {canMutate && (
          <button
            type="button"
            onClick={() => setShowAdd(true)}
            className="min-h-[40px] px-4 rounded-xl bg-gradient-to-r from-[#10B981] to-[#0D9488] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs"
          >
            <Plus className="w-4 h-4" />
            Add Contact
          </button>
        )}
      </div>

      {errorMsg && (
        <p role="alert" className="text-xs text-red-700 bg-red-50 dark:bg-red-950/50 dark:text-red-300 border border-red-200 dark:border-red-900 rounded-xl px-3 py-2">
          {errorMsg}
        </p>
      )}

      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          aria-label="Search contacts"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search contacts"
          className="w-full min-h-[44px] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 pl-10 pr-4 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-600"
        />
      </div>

      {showAdd && (
        <form
          onSubmit={handleAddContact}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 shadow-xs"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">New Contact</h3>
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              aria-label="Close new contact form"
              className="p-1 text-slate-400 hover:text-slate-700"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="text"
              required
              aria-label="Contact name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Contact name"
              className="min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 text-sm text-slate-900 dark:text-slate-100"
            />
            <input
              type="text"
              required
              aria-label="Phone number"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+91 phone number"
              className="min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 text-sm font-mono text-slate-900 dark:text-slate-100"
            />
            <input
              type="text"
              aria-label="Business and city"
              value={business}
              onChange={(e) => setBusiness(e.target.value)}
              placeholder="Business & city"
              className="min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 text-sm text-slate-900 dark:text-slate-100"
            />
            <select
              aria-label="Preferred language"
              value={language}
              onChange={(e) => setLanguage(e.target.value as SupportedLanguage)}
              className="min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 text-sm text-slate-900 dark:text-slate-100"
            >
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  Speaks {l.name} ({l.nativeName})
                </option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="min-h-[40px] px-3 text-xs font-medium text-slate-600 dark:text-slate-400"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[40px] px-4 rounded-xl bg-emerald-600 text-white text-xs font-semibold"
            >
              {saving ? 'Saving...' : 'Save Contact'}
            </button>
          </div>
        </form>
      )}

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden shadow-xs">
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No contacts found.
          </div>
        ) : (
          filtered.map((contact, idx) => {
            const initial = (contact.name[0] || 'C').toUpperCase();
            const tint = CONTACT_TINTS[idx % CONTACT_TINTS.length];
            const showAvatar = Boolean(contact.avatar_url && !failedAvatars[contact.id]);

            if (editingId === contact.id) {
              return (
                <form
                  key={contact.id}
                  onSubmit={handleSaveEdit}
                  className="p-4 space-y-2.5 bg-slate-50/70 dark:bg-slate-800/50"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      required
                      aria-label="Edit contact name"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-slate-100"
                    />
                    <input
                      type="text"
                      required
                      aria-label="Edit phone number"
                      value={editPhone}
                      onChange={(e) => setEditPhone(e.target.value)}
                      className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm font-mono text-slate-900 dark:text-slate-100"
                    />
                    <input
                      type="text"
                      aria-label="Edit business and city"
                      value={editBusiness}
                      onChange={(e) => setEditBusiness(e.target.value)}
                      placeholder="Business & city"
                      className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-slate-100"
                    />
                    <select
                      aria-label="Edit language"
                      value={editLanguage}
                      onChange={(e) => setEditLanguage(e.target.value as SupportedLanguage)}
                      className="min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-sm text-slate-900 dark:text-slate-100"
                    >
                      {LANGUAGES.map((l) => (
                        <option key={l.code} value={l.code}>
                          Speaks {l.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="min-h-[36px] px-3 text-xs font-medium text-slate-600 dark:text-slate-400"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="min-h-[36px] px-3.5 rounded-xl bg-emerald-600 text-white text-xs font-semibold inline-flex items-center gap-1"
                    >
                      <Check className="w-3.5 h-3.5" />
                      Save
                    </button>
                  </div>
                </form>
              );
            }

            return (
              <div
                key={contact.id}
                className="min-h-[72px] px-4 py-3 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  {showAvatar ? (
                    <img
                      src={contact.avatar_url}
                      alt={contact.name}
                      referrerPolicy="no-referrer"
                      onError={() =>
                        setFailedAvatars((prev) => ({ ...prev, [contact.id]: true }))
                      }
                      className="w-10 h-10 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                    />
                  ) : (
                    <div
                      className={`w-10 h-10 rounded-full font-semibold text-sm flex items-center justify-center shrink-0 ${tint}`}
                    >
                      {initial}
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {contact.name}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {contact.business_name ? `${contact.business_name} · ` : ''}
                      {getLanguageLabel(contact.preferred_language)}
                    </p>
                    <p className="text-[11px] font-mono text-slate-400 dark:text-slate-500 truncate">
                      {contact.phone_number}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {canMutate && (
                    <button
                      type="button"
                      onClick={() => startEdit(contact)}
                      aria-label={`Edit ${contact.name}`}
                      className="min-h-[44px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                  )}
                  {canDelete && (
                    <button
                      type="button"
                      onClick={() => void handleDelete(contact)}
                      aria-label={`Delete ${contact.name}`}
                      className="min-h-[44px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-400 hover:text-red-600"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onCallContact(contact)}
                    aria-label={`Call ${contact.name}`}
                    className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 transition-colors"
                  >
                    <Phone className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
