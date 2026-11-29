import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Bot,
  Check,
  Copy,
  FileSpreadsheet,
  Languages,
  Loader2,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  ActionItem,
  BusinessRecord,
  CallSession,
  CallSummary,
  Contact,
  LanguageOrAuto,
  Project,
  SupportedLanguage,
  TeamMember,
  UserProfile,
} from '../types';
import { getLanguageLabel } from '../lib/format';
import { apiFetch } from '../lib/api';
import { logBatchTranslationAuditFs } from '../lib/firestoreStore';

export interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
}

interface BatchTranslationItem {
  id: string;
  source_text: string;
  source_language: SupportedLanguage;
  translated_text: string;
}

interface AssistantViewProps {
  user: UserProfile;
  workspaceId: string;
  actor: TeamMember;
  contacts: Contact[];
  projects: Project[];
  calls: CallSession[];
  summaries: CallSummary[];
  records: BusinessRecord[];
  actionItems: ActionItem[];
  messages: AssistantMessage[];
  aiKeyConfigured?: boolean;
  onMessagesChange: (updater: (prev: AssistantMessage[]) => AssistantMessage[]) => void;
}

const QUICK_PROMPTS = [
  'What are my pending orders and follow-up tasks?',
  'Summarize my recent calls',
  'Draft a polite supplier price inquiry in Hindi',
  'How do I start a live translated voice call?',
];

const SAMPLE_BATCH_LINES = [
  '200 bags 1121 Steam Basmati Rice at ₹4,500/bag',
  'Confirm dispatch before 15th December with GST invoice',
  '30 days credit after delivery verification',
  'कृपया माल भेजने से पहले क्वालिटी सर्टिफिकेट व्हाट्सएप करें।',
].join('\n');

export function AssistantView({
  user,
  workspaceId,
  actor,
  contacts,
  projects,
  calls,
  summaries,
  records,
  actionItems,
  messages,
  aiKeyConfigured = true,
  onMessagesChange,
}: AssistantViewProps) {
  const [subMode, setSubMode] = useState<'chat' | 'batch'>('chat');

  // Chat state
  const [draft, setDraft] = useState<string>('');
  const [sending, setSending] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [replyLang, setReplyLang] = useState<'auto' | SupportedLanguage>('auto');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  // Batch translation state
  const [batchSourceLang, setBatchSourceLang] = useState<LanguageOrAuto>('auto');
  const [batchTargetLang, setBatchTargetLang] = useState<SupportedLanguage>(
    user.preferred_language === 'en' ? 'hi' : 'en'
  );
  const [batchContext, setBatchContext] = useState<string>(user.business_name);
  const [batchInput, setBatchInput] = useState<string>('');
  const [batchResults, setBatchResults] = useState<BatchTranslationItem[]>([]);
  const [batchLatency, setBatchLatency] = useState<number | null>(null);
  const [batchLoading, setBatchLoading] = useState<boolean>(false);
  const [batchError, setBatchError] = useState<string>('');
  const [copiedAllBatch, setCopiedAllBatch] = useState<boolean>(false);

  useEffect(() => {
    if (subMode === 'chat') {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, sending, subMode]);

  async function sendMessage(rawText: string) {
    const trimmed = rawText.trim();
    if (!trimmed || sending) return;

    setErrorMsg('');
    setDraft('');

    const userMsg: AssistantMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: trimmed,
      createdAt: new Date().toISOString(),
    };

    const historyPayload = messages.slice(-10).map((m) => ({ role: m.role, text: m.text }));
    onMessagesChange((prev) => [...prev, userMsg]);
    setSending(true);

    try {
      const summaryByCall = new Map(summaries.map((s) => [s.call_id, s]));
      const workspaceContext = {
        userName: user.name,
        businessName: user.business_name,
        preferredLanguage: user.preferred_language,
        contactsSummary: contacts
          .slice(0, 12)
          .map((c) => `${c.name} (${c.business_name || 'No business'}, ${c.preferred_language})`)
          .join('; '),
        projectsSummary: projects
          .slice(0, 10)
          .map((p) => `${p.name} [${p.status}]`)
          .join('; '),
        recentCallsSummary: calls
          .slice(0, 8)
          .map((c) => {
            const sum = summaryByCall.get(c.id);
            const purpose = sum?.structured_summary?.main_purpose || c.topic || 'General call';
            return `${c.contact_name} (${c.call_status}, ${c.source_language}->${c.target_language}, ${purpose})`;
          })
          .join('; '),
        recordsSummary: records
          .slice(0, 12)
          .map(
            (r) =>
              `${r.record_type}: ${r.product_name || r.title}${
                r.quantity !== null ? ` (${r.quantity} ${r.unit})` : ''
              }${r.total_amount !== null ? ` ₹${r.total_amount}` : ''} [${r.business_status} / ${
                r.approval_status
              }${r.fulfillment_status ? ` / ${r.fulfillment_status}` : ''}]`
          )
          .join('; '),
        openActionsSummary: actionItems
          .filter((a) => a.status === 'Open')
          .slice(0, 10)
          .map((a) => `${a.title}${a.due_date ? ` (due ${a.due_date})` : ''}`)
          .join('; '),
      };

      const res = await apiFetch('/api/ai/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: trimmed,
          history: historyPayload,
          reply_language: replyLang,
          workspaceContext,
        }),
      });
      const data = (await res.json()) as { reply?: string; error?: string };
      if (!res.ok || !data.reply) {
        throw new Error(data.error || 'Unable to get a response right now.');
      }

      const assistantMsg: AssistantMessage = {
        id: `a_${Date.now()}`,
        role: 'assistant',
        text: data.reply,
        createdAt: new Date().toISOString(),
      };
      onMessagesChange((prev) => [...prev, assistantMsg]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Assistant request failed.');
    } finally {
      setSending(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void sendMessage(draft);
  }

  function handleCopy(id: string, text: string) {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1800);
    });
  }

  async function handleRunBatchTranslate(e: FormEvent) {
    e.preventDefault();
    const lines = batchInput
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 50);

    if (lines.length === 0) {
      setBatchError('Enter at least one line to translate.');
      return;
    }

    setBatchLoading(true);
    setBatchError('');
    try {
      const res = await apiFetch('/api/translate/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: lines.map((text, idx) => ({ id: `line-${idx + 1}`, text })),
          source_language: batchSourceLang,
          target_language: batchTargetLang,
          business_context: batchContext,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Batch translation failed.');
      }
      const results = Array.isArray(data.results) ? data.results : [];
      setBatchResults(results);
      setBatchLatency(typeof data.latencyMs === 'number' ? data.latencyMs : null);
      if (results.length > 0) {
        void logBatchTranslationAuditFs(
          workspaceId,
          actor,
          results.length,
          batchSourceLang,
          batchTargetLang
        ).catch(() => {});
      }
    } catch (err) {
      setBatchError(err instanceof Error ? err.message : 'Batch translation error.');
    } finally {
      setBatchLoading(false);
    }
  }

  function handleCopyAllBatch() {
    if (batchResults.length === 0) return;
    const text = batchResults.map((r) => r.translated_text).join('\n');
    navigator.clipboard.writeText(text).then(() => {
      setCopiedAllBatch(true);
      window.setTimeout(() => setCopiedAllBatch(false), 1800);
    });
  }

  function handleDownloadBatchCsv() {
    if (batchResults.length === 0) return;
    const esc = (v: string) => {
      const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
      return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const header = 'Source Language,Source Text,Target Language,Translated Text';
    const rows = batchResults.map((r) =>
      [r.source_language, r.source_text, batchTargetLang, r.translated_text].map(esc).join(',')
    );
    const csv = `\uFEFF${header}\r\n${rows.join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vyaparvoice-batch-${batchTargetLang}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1200);
  }

  return (
    <div className="max-w-2xl mx-auto bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs flex flex-col h-full min-h-0">
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#10B981] to-[#0D9488] text-white flex items-center justify-center shrink-0 shadow-xs">
            {subMode === 'chat' ? <Bot className="w-5 h-5" /> : <Languages className="w-5 h-5" />}
          </div>
          <div className="min-w-0">
            <h1 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
              {subMode === 'chat' ? 'Business Assistant' : 'Batch Translation'}
            </h1>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {subMode === 'chat'
                ? 'Orders, call help, message drafts & trade Q&A'
                : 'Translate up to 50 SKU lines or terms at once'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <div
            role="tablist"
            aria-label="Assistant tools"
            className="flex items-center gap-0.5 p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800"
          >
            <button
              type="button"
              role="tab"
              aria-selected={subMode === 'chat'}
              onClick={() => setSubMode('chat')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                subMode === 'chat'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Chat
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subMode === 'batch'}
              onClick={() => setSubMode('batch')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                subMode === 'batch'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Batch
            </button>
          </div>

          {subMode === 'chat' && (
            <>
              <select
                aria-label="Assistant reply language"
                value={replyLang}
                onChange={(e) => setReplyLang(e.target.value as 'auto' | SupportedLanguage)}
                className="min-h-[34px] rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2 text-[11px] font-semibold text-slate-700 dark:text-slate-200"
              >
                <option value="auto">Auto reply</option>
                <option value="en">English</option>
                <option value="ta">Tamil</option>
                <option value="hi">Hindi</option>
              </select>

              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onMessagesChange(() => []);
                    setErrorMsg('');
                  }}
                  aria-label="Clear chat"
                  className="min-h-[34px] min-w-[34px] rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center justify-center"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {!aiKeyConfigured && (
        <div className="px-4 py-2 bg-amber-50 dark:bg-amber-950/40 border-b border-amber-200 dark:border-amber-800 flex items-center gap-2 text-xs text-amber-800 dark:text-amber-200 shrink-0">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>
            AI key not set (<code>GEMINI_API_KEY</code>). Calls, contacts, orders, projects, and
            billing work without keys; set <code>GEMINI_API_KEY</code> to enable AI replies and
            batch translation.
          </span>
        </div>
      )}

      {subMode === 'chat' ? (
        <>
          {/* Chat Messages Area */}
          <div
            aria-live="polite"
            className="flex-1 min-h-0 touch-scroll p-4 space-y-3 bg-[#F8FAFC] dark:bg-slate-950"
          >
            {messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center py-6 px-3">
                <div className="w-12 h-12 rounded-2xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-400 flex items-center justify-center mb-3">
                  <Sparkles className="w-6 h-6" />
                </div>
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Hi {user.name.split(' ')[0]}, how can I assist you?
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-sm leading-relaxed">
                  Ask about your recent calls, pending orders, or draft supplier messages in{' '}
                  {getLanguageLabel('en')}, {getLanguageLabel('ta')}, or {getLanguageLabel('hi')}.
                </p>

                <div className="mt-5 w-full max-w-md grid grid-cols-1 sm:grid-cols-2 gap-2 text-left">
                  {QUICK_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => void sendMessage(prompt)}
                      className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-300 dark:hover:border-emerald-700 hover:bg-emerald-50/40 dark:hover:bg-emerald-950/30 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <>
                {messages.map((msg) => {
                  const isUser = msg.role === 'user';
                  return (
                    <div
                      key={msg.id}
                      className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
                    >
                      <div
                        className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${
                          isUser
                            ? 'bg-gradient-to-r from-[#10B981] to-[#0D9488] text-white shadow-xs'
                            : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-100 shadow-xs'
                        }`}
                      >
                        <p>{msg.text}</p>
                        {!isUser && (
                          <div className="mt-1.5 flex justify-end">
                            <button
                              type="button"
                              onClick={() => handleCopy(msg.id, msg.text)}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                            >
                              {copiedId === msg.id ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-600" />
                                  <span className="text-emerald-700 dark:text-emerald-400">
                                    Copied
                                  </span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  <span>Copy</span>
                                </>
                              )}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}

                {sending && (
                  <div className="flex justify-start">
                    <div className="rounded-2xl px-3.5 py-2.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300 inline-flex items-center gap-2 shadow-xs">
                      <Loader2 className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 animate-spin" />
                      Thinking...
                    </div>
                  </div>
                )}
              </>
            )}
            <div ref={endRef} />
          </div>

          {/* Input Footer */}
          <div className="p-3 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 space-y-2 shrink-0">
            {messages.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                {QUICK_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={sending}
                    onClick={() => void sendMessage(prompt)}
                    className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-300 whitespace-nowrap shrink-0 transition-colors disabled:opacity-50"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            )}

            {errorMsg && (
              <p
                role="alert"
                className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-xl px-3 py-2"
              >
                {errorMsg}
              </p>
            )}

            <form onSubmit={handleSubmit} className="flex items-center gap-2">
              <input
                type="text"
                aria-label="Message for business assistant"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                disabled={sending}
                placeholder="Ask anything about your calls, orders, or trade..."
                className="flex-1 min-w-0 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 text-sm text-slate-900 dark:text-slate-100 focus:bg-white dark:focus:bg-slate-900 focus:outline-none focus:border-emerald-600"
              />
              <button
                type="submit"
                disabled={!draft.trim() || sending}
                aria-label="Send message to assistant"
                className="min-h-[44px] min-w-[44px] rounded-xl bg-gradient-to-r from-[#10B981] to-[#0D9488] hover:from-[#059669] hover:to-[#0F766E] disabled:opacity-40 text-white flex items-center justify-center shrink-0 shadow-xs"
              >
                {sending ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Send className="w-4 h-4" />
                )}
              </button>
            </form>
          </div>
        </>
      ) : (
        /* Batch Translation Panel */
        <div className="flex-1 min-h-0 touch-scroll p-4 space-y-4 bg-[#F8FAFC] dark:bg-slate-950">
          <form onSubmit={handleRunBatchTranslate} className="space-y-3">
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  From Language
                </label>
                <select
                  aria-label="Batch source language"
                  value={batchSourceLang}
                  onChange={(e) => setBatchSourceLang(e.target.value as LanguageOrAuto)}
                  className="w-full min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-800 dark:text-slate-100"
                >
                  <option value="auto">Auto-detect</option>
                  <option value="en">English</option>
                  <option value="ta">Tamil (தமிழ்)</option>
                  <option value="hi">Hindi (हिन्दी)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Translate To
                </label>
                <select
                  aria-label="Batch target language"
                  value={batchTargetLang}
                  onChange={(e) => setBatchTargetLang(e.target.value as SupportedLanguage)}
                  className="w-full min-h-[40px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs font-semibold text-slate-800 dark:text-slate-100"
                >
                  <option value="en">English</option>
                  <option value="ta">Tamil (தமிழ்)</option>
                  <option value="hi">Hindi (हिन्दी)</option>
                </select>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  Trade lines / SKUs (1 per line, up to 50)
                </label>
                <button
                  type="button"
                  onClick={() => setBatchInput(SAMPLE_BATCH_LINES)}
                  className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                >
                  Load sample list
                </button>
              </div>
              <textarea
                rows={4}
                value={batchInput}
                onChange={(e) => setBatchInput(e.target.value)}
                placeholder="Paste product descriptions, invoice terms, or supplier notes (one per line)..."
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-600"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                Business Context (optional)
              </label>
              <input
                type="text"
                value={batchContext}
                onChange={(e) => setBatchContext(e.target.value)}
                placeholder="e.g., Wholesale spice order"
                className="w-full min-h-[38px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-xs text-slate-900 dark:text-slate-100"
              />
            </div>

            {batchError && (
              <p
                role="alert"
                className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-xl px-3 py-2"
              >
                {batchError}
              </p>
            )}

            <button
              type="submit"
              disabled={batchLoading || !batchInput.trim()}
              className="w-full h-11 rounded-xl bg-gradient-to-r from-[#10B981] to-[#0D9488] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50 shadow-xs"
            >
              {batchLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Translating Batch...
                </>
              ) : (
                <>
                  <Languages className="w-4 h-4" />
                  Translate All Lines
                </>
              )}
            </button>
          </form>

          {batchResults.length > 0 && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold text-slate-900 dark:text-slate-100">
                  Translated ({batchResults.length}){' '}
                  {batchLatency !== null && (
                    <span className="font-mono font-normal text-slate-500">
                      · {batchLatency}ms
                    </span>
                  )}
                </p>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleCopyAllBatch}
                    className="min-h-[30px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1"
                  >
                    {copiedAllBatch ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-600" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" /> Copy All
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadBatchCsv}
                    className="min-h-[30px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1"
                  >
                    <FileSpreadsheet className="w-3 h-3 text-emerald-600" /> CSV
                  </button>
                </div>
              </div>

              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {batchResults.map((row) => (
                  <div key={row.id} className="py-2.5 first:pt-0 last:pb-0 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                        {getLanguageLabel(row.source_language)} →{' '}
                        {getLanguageLabel(batchTargetLang)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy(row.id, row.translated_text)}
                        className="text-[11px] text-slate-400 hover:text-emerald-700 inline-flex items-center gap-1"
                      >
                        {copiedId === row.id ? (
                          <Check className="w-3 h-3 text-emerald-600" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">{row.source_text}</p>
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                      {row.translated_text}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
