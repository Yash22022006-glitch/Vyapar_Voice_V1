import { GoogleGenAI, Modality, ThinkingLevel, Type, type LiveServerMessage } from '@google/genai';
import type {
  BusinessStatus,
  CallSession,
  CallTranscriptSegment,
  LanguageOrAuto,
  StructuredSummary,
  SupportedLanguage,
} from '../src/types.ts';

const LANGUAGE_NAMES: Record<SupportedLanguage, string> = {
  en: 'English',
  ta: 'Tamil',
  hi: 'Hindi',
};

const VOICE_FOR_LANGUAGE: Record<SupportedLanguage, string> = {
  en: 'Kore',
  ta: 'Zephyr',
  hi: 'Puck',
};

export function isGeminiConfigured(): boolean {
  const apiKey = (process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) return false;
  const upper = apiKey.toUpperCase();
  if (
    upper === 'MY_GEMINI_API_KEY' ||
    upper === 'YOUR_GEMINI_API_KEY' ||
    upper === 'YOUR_GEMINI_API_KEY_HERE' ||
    upper.includes('PLACEHOLDER')
  ) {
    return false;
  }
  return true;
}

function getAiClient(): GoogleGenAI {
  if (!isGeminiConfigured()) {
    const err = new Error(
      'AI key not set (GEMINI_API_KEY is not configured). Set GEMINI_API_KEY to enable live translation, speech synthesis, and AI business summaries.'
    );
    (err as Error & { statusCode?: number }).statusCode = 503;
    throw err;
  }

  return new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY!.trim(),
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isTransientHighDemandError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    msg.includes('503') ||
    msg.includes('429') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('high demand') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('timed out') ||
    msg.includes('Timeout') ||
    msg.includes('aborted')
  );
}

async function generateTextWithFallback(
  ai: GoogleGenAI,
  buildParams: (model: string) => Parameters<typeof ai.models.generateContent>[0]
) {
  const attempts: Array<{ model: string; timeoutMs: number }> = [
    { model: 'gemini-4-hydrogen', timeoutMs: 25000 },
    { model: 'gemini-3.1-flash-lite', timeoutMs: 25000 },
  ];

  let lastErr: unknown;
  for (const step of attempts) {
    try {
      return await Promise.race([
        ai.models.generateContent(buildParams(step.model)),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`${step.model} timed out after ${step.timeoutMs}ms`)), step.timeoutMs)
        ),
      ]);
    } catch (err) {
      lastErr = err;
      if (!isTransientHighDemandError(err)) {
        throw err;
      }
    }
  }
  throw lastErr;
}

function detectLanguageHeuristic(text: string): SupportedLanguage | null {
  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta';
  if (/[\u0900-\u097F]/.test(text)) return 'hi';
  return null;
}

export async function detectTextLanguage(text: string): Promise<SupportedLanguage> {
  const trimmed = text.trim();
  if (!trimmed) return 'en';
  const scriptMatch = detectLanguageHeuristic(trimmed);
  if (scriptMatch) return scriptMatch;

  const ai = getAiClient();
  const response = await generateTextWithFallback(ai, (model) => ({
    model,
    contents: `Identify the primary language of this business utterance. It may be English ("en"), Tamil ("ta", including romanized Tanglish), or Hindi ("hi", including romanized Hinglish).
Return JSON with detected_language as exactly one of: "en", "ta", "hi".
Text: "${trimmed.slice(0, 500)}"`,
    config: {
      ...(model === 'gemini-4-hydrogen'
        ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
        : {}),
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          detected_language: { type: Type.STRING },
        },
        required: ['detected_language'],
      },
    },
  }));

  try {
    const parsed = JSON.parse((response.text ?? '{}').trim()) as { detected_language?: string };
    if (parsed.detected_language === 'ta' || parsed.detected_language === 'hi' || parsed.detected_language === 'en') {
      return parsed.detected_language;
    }
  } catch {
    // fallback
  }
  return 'en';
}

export async function connectLiveTranslateSession(params: {
  sourceLanguage?: SupportedLanguage;
  targetLanguage: SupportedLanguage;
  onMessage: (message: LiveServerMessage) => void;
  onError?: (err: unknown) => void;
  onClose?: () => void;
}) {
  const ai = getAiClient();
  return ai.live.connect({
    model: 'gemini-3.5-live-translate-preview',
    config: {
      responseModalities: [Modality.AUDIO],
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      translationConfig: {
        targetLanguageCode: params.targetLanguage,
        echoTargetLanguage: Boolean(params.sourceLanguage && params.sourceLanguage === params.targetLanguage),
      },
    } as Record<string, unknown>,
    callbacks: {
      onmessage: params.onMessage,
      onerror: (e: unknown) => params.onError?.(e),
      onclose: () => params.onClose?.(),
    },
  });
}

export async function translateBusinessUtterance(params: {
  text: string;
  sourceLanguage: LanguageOrAuto;
  targetLanguage: SupportedLanguage;
  businessContext?: string;
  preserveNumbers?: boolean;
}): Promise<{ translatedText: string; detectedLanguage: SupportedLanguage; latencyMs: number }> {
  const started = Date.now();
  const trimmed = params.text.trim();
  if (!trimmed) {
    return {
      translatedText: '',
      detectedLanguage: params.sourceLanguage === 'auto' ? 'en' : params.sourceLanguage,
      latencyMs: 0,
    };
  }

  let resolvedSource: SupportedLanguage =
    params.sourceLanguage === 'auto'
      ? await detectTextLanguage(trimmed)
      : params.sourceLanguage;

  const ai = getAiClient();
  const sourceLabel = LANGUAGE_NAMES[resolvedSource];
  const targetLabel = LANGUAGE_NAMES[params.targetLanguage];

  const numberRule =
    params.preserveNumbers === false
      ? '- Keep business numbers clear.'
      : '- Preserve exact numbers, quantities, weights, dozens, units, currencies (₹/INR), unit prices, product names, and dates without altering or rounding them.';

  const response = await generateTextWithFallback(ai, (model) => ({
    model,
    contents: `Translate this spoken business call utterance into ${targetLabel} (expected speaker language: ${sourceLabel}).
${params.businessContext ? `Context: ${params.businessContext}\n` : ''}
Rules:
- If the utterance is already completely in ${targetLabel}, refine it cleanly in natural spoken ${targetLabel} without changing its meaning.
${numberRule}
- Keep natural spoken business register suitable for voice playback.
- Return ONLY the translated text in ${targetLabel}, with no quotes, explanations, or romanization.

Utterance:
${trimmed}`,
    config:
      model === 'gemini-4-hydrogen'
        ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
        : undefined,
  }));

  const translatedText = (response.text ?? '').trim();
  return {
    translatedText: translatedText || trimmed,
    detectedLanguage: resolvedSource,
    latencyMs: Date.now() - started,
  };
}

export async function transcribeBusinessAudio(params: {
  base64Audio: string;
  mimeType: string;
  sourceLanguage: LanguageOrAuto;
}): Promise<{ transcript: string; detectedLanguage: SupportedLanguage; latencyMs: number }> {
  const started = Date.now();
  const ai = getAiClient();

  const langHint =
    params.sourceLanguage === 'auto'
      ? 'Automatically detect whether the speaker is using English, Tamil, or Hindi (or code-mixed business terms), and transcribe in the native script of the primary spoken language.'
      : `The speaker is speaking ${LANGUAGE_NAMES[params.sourceLanguage]}. Transcribe strictly in ${LANGUAGE_NAMES[params.sourceLanguage]} (using native ${LANGUAGE_NAMES[params.sourceLanguage]} script), keeping numbers, units, and product names intact. Do NOT translate the spoken words into another language.`;

  const response = await ai.models.generateContent({
    model: 'gemini-3.5-transcribe',
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: params.mimeType,
            data: params.base64Audio,
          },
        },
        {
          text: `Transcribe the exact words spoken in this business call audio. ${langHint} Preserve all numbers, quantities, units (kg, dozen, bags, packs), prices, and product names verbatim. If the clip contains only silence, breathing, or background noise with no clear words, return an empty response. Return only the transcription text without commentary.`,
        },
      ],
    },
  });

  const transcript = (response.text ?? '').trim();
  let detectedLanguage: SupportedLanguage =
    params.sourceLanguage === 'auto' ? 'en' : params.sourceLanguage;

  if (transcript && params.sourceLanguage === 'auto') {
    detectedLanguage = await detectTextLanguage(transcript);
  }

  return {
    transcript,
    detectedLanguage,
    latencyMs: Date.now() - started,
  };
}

export async function synthesizeTranslatedSpeech(params: {
  text: string;
  language: SupportedLanguage;
}): Promise<{ base64Wav: string; mimeType: string } | null> {
  const trimmed = params.text.trim();
  if (!trimmed) {
    return null;
  }

  const ai = getAiClient();
  const voiceName = VOICE_FOR_LANGUAGE[params.language];
  const langLabel = LANGUAGE_NAMES[params.language];

  const response = await ai.models.generateContent({
    model: 'gemini-3.8-flash-lite-tts',
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: trimmed,
            speechMetadata: {
              style: `Clear, natural ${langLabel} business telephone interpreter`,
            },
          },
        ],
      },
    ],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName },
        },
      },
    },
  });

  const inline = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
  if (!inline?.data) {
    return null;
  }
  return {
    base64Wav: inline.data,
    mimeType: inline.mimeType || 'audio/wav',
  };
}

export interface BatchTranslateItemResult {
  id: string;
  source_text: string;
  source_language: SupportedLanguage;
  translated_text: string;
}

export async function batchTranslateTexts(params: {
  items: Array<{ id: string; text: string }>;
  sourceLanguage: LanguageOrAuto;
  targetLanguage: SupportedLanguage;
  businessContext?: string;
}): Promise<{ results: BatchTranslateItemResult[]; latencyMs: number }> {
  const started = Date.now();
  const cleanItems = params.items
    .map((item) => ({ id: item.id, text: item.text.trim() }))
    .filter((item) => item.text.length > 0)
    .slice(0, 50);

  if (cleanItems.length === 0) {
    return { results: [], latencyMs: 0 };
  }

  const ai = getAiClient();
  const targetLabel = LANGUAGE_NAMES[params.targetLanguage];
  const sourceInstruction =
    params.sourceLanguage === 'auto'
      ? 'Auto-detect each line’s source language ("en", "ta", or "hi").'
      : `Source language is ${LANGUAGE_NAMES[params.sourceLanguage]} ("${params.sourceLanguage}").`;

  const response = await generateTextWithFallback(ai, (model) => ({
    model,
    contents: `Translate the following list of business trade lines into ${targetLabel}.
${sourceInstruction}
${params.businessContext ? `Business context: ${params.businessContext}\n` : ''}
Rules:
- Preserve exact numbers, quantities, weights, SKUs, currencies (₹/INR), unit prices, and dates verbatim.
- Return one output entry for every input item with matching "id".
- For "source_language", return strictly "en", "ta", or "hi".
- Return natural business ${targetLabel} text in "translated_text".

Items JSON:
${JSON.stringify(cleanItems)}`,
    config: {
      ...(model === 'gemini-4-hydrogen'
        ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
        : {}),
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          results: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.STRING },
                source_language: { type: Type.STRING },
                translated_text: { type: Type.STRING },
              },
              required: ['id', 'source_language', 'translated_text'],
            },
          },
        },
        required: ['results'],
      },
    },
  }));

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    results?: Array<{ id: string; source_language?: string; translated_text?: string }>;
  };

  const resultMap = new Map((parsed.results ?? []).map((r) => [r.id, r]));
  const normalized: BatchTranslateItemResult[] = cleanItems.map((item) => {
    const hit = resultMap.get(item.id);
    const langRaw = hit?.source_language;
    const validLang: SupportedLanguage =
      langRaw === 'en' || langRaw === 'ta' || langRaw === 'hi'
        ? langRaw
        : detectLanguageHeuristic(item.text) ??
          (params.sourceLanguage === 'auto' ? 'en' : params.sourceLanguage);
    return {
      id: item.id,
      source_text: item.text,
      source_language: validLang,
      translated_text: hit?.translated_text?.trim() || item.text,
    };
  });

  return {
    results: normalized,
    latencyMs: Date.now() - started,
  };
}

export interface GeneratedBusinessExtraction {
  summary_text: string;
  structured_summary: StructuredSummary;
  extracted_records: Array<{
    record_type: 'Order' | 'Quote' | 'Agreement' | 'Inquiry';
    title: string;
    product_name: string;
    product_specifications: string;
    quantity: number | null;
    unit: string;
    unit_price: number | null;
    currency: string;
    total_amount: number | null;
    delivery_date: string;
    payment_terms: string;
    business_status: BusinessStatus;
    uncertainty_notes: string;
  }>;
  action_items: Array<{
    title: string;
    description: string;
    assigned_to: string;
    due_date: string;
  }>;
}

export async function generateCallBusinessIntelligence(params: {
  call: CallSession;
  transcripts: CallTranscriptSegment[];
  callerName: string;
}): Promise<GeneratedBusinessExtraction> {
  const ai = getAiClient();

  const formattedTranscript = params.transcripts
    .map(
      (seg) =>
        `[${seg.timestamp_seconds}s] ${seg.speaker_name} (${LANGUAGE_NAMES[seg.source_language]}): ${seg.transcript_text}\n  -> Translated (${LANGUAGE_NAMES[seg.target_language]}): ${seg.translated_text}`
    )
    .join('\n');

  const prompt = `Analyze this multilingual business call transcript and produce a strictly factual structured business summary and draft records.

Call Metadata:
- Caller: ${params.callerName} (${LANGUAGE_NAMES[params.call.source_language]})
- Other Participant: ${params.call.contact_name} (${params.call.contact_business || 'Unknown business'}, ${LANGUAGE_NAMES[params.call.target_language]})
- Duration: ${params.call.duration_seconds} seconds
${params.call.topic ? `- Call Topic: ${params.call.topic}\n` : ''}
Strict Accuracy & Anti-Hallucination Rules:
1. NEVER invent product specifications, prices, quantities, delivery dates, or payment terms.
2. If a field was not explicitly stated in the transcript, leave string fields empty ("") and numeric fields null.
3. NEVER mark a deal as "Agreed" or "Ordered" unless BOTH sides explicitly confirmed it in the transcript. Use "Discussed", "Proposed", or "Negotiating" when prices or quantities are still open or countered.
4. Highlight any conflicting or unconfirmed numbers in conflicts_or_uncertainties and uncertainty_notes.
5. Compute total_amount only if both quantity and unit_price are clearly stated for the same unit; otherwise set total_amount to null.

Transcript:
${formattedTranscript || '(No transcript segments recorded during this call.)'}`;

  const response = await generateTextWithFallback(ai, (model) => ({
    model,
    contents: prompt,
    config: {
      ...(model === 'gemini-4-hydrogen'
        ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
        : {}),
      systemInstruction:
        'You are VyaparVoice Business Extraction Engine. Extract factual B2B trade terms with zero fabrication. Create one extracted_records entry per distinct product ordered or discussed.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          summary_text: { type: Type.STRING },
          structured_summary: {
            type: Type.OBJECT,
            properties: {
              main_purpose: { type: Type.STRING },
              discussion_points: { type: Type.ARRAY, items: { type: Type.STRING } },
              agreements: { type: Type.ARRAY, items: { type: Type.STRING } },
              pending_questions: { type: Type.ARRAY, items: { type: Type.STRING } },
              conflicts_or_uncertainties: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: [
              'main_purpose',
              'discussion_points',
              'agreements',
              'pending_questions',
              'conflicts_or_uncertainties',
            ],
          },
          extracted_records: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                record_type: {
                  type: Type.STRING,
                  description: 'One of: Order, Quote, Agreement, Inquiry',
                },
                title: { type: Type.STRING },
                product_name: { type: Type.STRING },
                product_specifications: { type: Type.STRING },
                quantity: { type: Type.NUMBER, nullable: true },
                unit: { type: Type.STRING },
                unit_price: { type: Type.NUMBER, nullable: true },
                currency: { type: Type.STRING },
                total_amount: { type: Type.NUMBER, nullable: true },
                delivery_date: { type: Type.STRING },
                payment_terms: { type: Type.STRING },
                business_status: {
                  type: Type.STRING,
                  description:
                    'One of: Discussed, Proposed, Negotiating, Agreed, Ordered, Delivered, Cancelled',
                },
                uncertainty_notes: { type: Type.STRING },
              },
              required: [
                'record_type',
                'title',
                'product_name',
                'product_specifications',
                'unit',
                'currency',
                'delivery_date',
                'payment_terms',
                'business_status',
                'uncertainty_notes',
              ],
            },
          },
          action_items: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                description: { type: Type.STRING },
                assigned_to: { type: Type.STRING },
                due_date: { type: Type.STRING },
              },
              required: ['title', 'description', 'assigned_to', 'due_date'],
            },
          },
        },
        required: ['summary_text', 'structured_summary', 'extracted_records', 'action_items'],
      },
    },
  }));

  const rawText = (response.text ?? '{}')
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  const parsed = JSON.parse(rawText || '{}') as GeneratedBusinessExtraction;
  return parsed;
}

export interface ParsedCallIntent {
  transcript: string;
  contact_name: string;
  matched_contact_id: string | null;
  topic: string;
  target_language: SupportedLanguage | null;
  detected_source_language: SupportedLanguage;
}

export async function parseVoiceCallIntent(params: {
  text?: string;
  base64Audio?: string;
  mimeType?: string;
  sourceLanguage: LanguageOrAuto;
  contacts: Array<{ id: string; name: string; business_name: string; preferred_language: SupportedLanguage }>;
}): Promise<ParsedCallIntent> {
  let transcript = (params.text ?? '').trim();
  let detectedSource: SupportedLanguage =
    params.sourceLanguage === 'auto' ? 'en' : params.sourceLanguage;

  if (!transcript && params.base64Audio) {
    const stt = await transcribeBusinessAudio({
      base64Audio: params.base64Audio,
      mimeType: params.mimeType || 'audio/webm',
      sourceLanguage: params.sourceLanguage,
    });
    transcript = stt.transcript;
    detectedSource = stt.detectedLanguage;
  } else if (transcript && params.sourceLanguage === 'auto') {
    detectedSource = await detectTextLanguage(transcript);
  }

  if (!transcript) {
    throw new Error('No speech or text detected.');
  }

  const ai = getAiClient();
  const contactsList = params.contacts
    .map((c) => `${c.id}: ${c.name} (${c.business_name}, speaks ${LANGUAGE_NAMES[c.preferred_language]})`)
    .join('\n');

  const response = await generateTextWithFallback(ai, (model) => ({
    model,
    contents: `Extract call setup details from this user voice command.
User contacts:
${contactsList || '(No saved contacts)'}

Spoken request:
"${transcript}"

Rules:
- Match the closest saved contact if the name matches, otherwise return matched_contact_id: null and extract the spoken contact_name.
- Summarize the commercial discussion topic concisely (e.g., "Order 100 bags of rice at ₹1,200 per bag").
- If a language is mentioned or matched from contact, set target_language ("en", "ta", or "hi"), else null.`,
    config: {
      ...(model === 'gemini-4-hydrogen'
        ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
        : {}),
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          contact_name: { type: Type.STRING },
          matched_contact_id: { type: Type.STRING, nullable: true },
          topic: { type: Type.STRING },
          target_language: { type: Type.STRING, nullable: true },
        },
        required: ['contact_name', 'topic'],
      },
    },
  }));

  const parsed = JSON.parse((response.text ?? '{}').trim()) as {
    contact_name?: string;
    matched_contact_id?: string | null;
    topic?: string;
    target_language?: string | null;
  };

  const validLang =
    parsed.target_language === 'en' || parsed.target_language === 'ta' || parsed.target_language === 'hi'
      ? parsed.target_language
      : null;

  return {
    transcript,
    contact_name: parsed.contact_name?.trim() || '',
    matched_contact_id: parsed.matched_contact_id || null,
    topic: parsed.topic?.trim() || transcript,
    target_language: validLang,
    detected_source_language: detectedSource,
  };
}

export async function answerBusinessAssistantQuery(params: {
  message: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  replyLanguage?: SupportedLanguage | 'auto';
  workspaceContext: {
    userName: string;
    businessName: string;
    preferredLanguage: SupportedLanguage;
    contactsSummary: string;
    projectsSummary: string;
    recentCallsSummary: string;
    recordsSummary: string;
    openActionsSummary: string;
  };
}): Promise<{ reply: string }> {
  const ai = getAiClient();
  const trimmed = params.message.trim();
  const replyLangRule =
    params.replyLanguage && params.replyLanguage !== 'auto'
      ? `Respond in ${LANGUAGE_NAMES[params.replyLanguage]}.`
      : `Reply in the same language the user wrote in (English, Tamil, or Hindi). If unclear, use ${LANGUAGE_NAMES[params.workspaceContext.preferredLanguage]}.`;

  const historyLines = (params.history ?? [])
    .slice(-10)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text}`)
    .join('\n');

  const systemInstruction = `You are VyaparVoice Assistant, a helpful, practical B2B trade and app assistant for ${params.workspaceContext.userName} (${params.workspaceContext.businessName}).

You can help the user with:
1. Checking their recent calls, orders, quotes, contacts, projects, and open follow-up tasks from the workspace context below (never fabricate records not present in the context).
2. Drafting supplier/buyer messages, quotations, payment reminders, or translations between English, Tamil, and Hindi.
3. Answering trade math (unit prices, totals, kg/dozen conversions) and general business questions.
4. Guiding them on using VyaparVoice:
   - Live translated calls: Home -> Start a Business Call (or Contacts -> call icon) -> Confirm languages -> Tap Live Voice to speak; pause ~1s or tap Translate.
   - Multi-device calls: Share the Room code/invite link from the Info icon during a call for real-time WebRTC P2P audio and translation.
   - Summaries & Orders: Calls tab (or Recent Calls) -> open a call -> review/edit and tap Approve & Save.

Rules:
- ${replyLangRule}
- Format using clean plain text with line breaks or simple dashes (no markdown symbols like ** or ##).
- Keep answers concise, clear, scannable, and practical (plain language, no unnecessary fluff).
- Do not mention internal file paths, API keys, or backend architecture.

Current Workspace Context:
- Contacts: ${params.workspaceContext.contactsSummary || 'None'}
- Projects: ${params.workspaceContext.projectsSummary || 'None'}
- Recent Calls: ${params.workspaceContext.recentCallsSummary || 'None'}
- Business Records (Orders/Quotes/Inquiries): ${params.workspaceContext.recordsSummary || 'None'}
- Open Follow-up Tasks: ${params.workspaceContext.openActionsSummary || 'None'}`;

  const prompt = historyLines
    ? `Conversation so far:\n${historyLines}\n\nUser: ${trimmed}`
    : trimmed;

  const response = await generateTextWithFallback(ai, (model) => ({
    model,
    contents: prompt,
    config: {
      ...(model === 'gemini-4-hydrogen'
        ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
        : {}),
      systemInstruction,
    },
  }));

  const reply = (response.text ?? '').trim();
  if (!reply) {
    throw new Error('Assistant returned an empty response. Please try again.');
  }
  return { reply };
}
