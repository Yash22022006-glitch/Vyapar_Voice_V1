import fs from 'fs';
import path from 'path';
import type {
  ActionItem,
  AuditLogEntry,
  BusinessRecord,
  CallSession,
  CallSummary,
  CallTranscriptSegment,
  Contact,
  DocumentTemplate,
  Project,
  ProjectCallLink,
  TeamMember,
  TradeNotification,
  UsageMetrics,
  UserProfile,
  UserRole,
  WorkspaceOrg,
} from '../src/types.ts';

export interface DatabaseSchema {
  users: UserProfile[];
  workspaces: WorkspaceOrg[];
  team_members: TeamMember[];
  contacts: Contact[];
  projects: Project[];
  calls: CallSession[];
  call_transcripts: CallTranscriptSegment[];
  call_summaries: CallSummary[];
  business_records: BusinessRecord[];
  project_call_links: ProjectCallLink[];
  action_items: ActionItem[];
  notifications: TradeNotification[];
  templates: DocumentTemplate[];
  audit_logs: AuditLogEntry[];
  usage_metrics: UsageMetrics;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'vyaparvoice.json');
export const RECORDINGS_DIR = path.join(DATA_DIR, 'recordings');

function createDefaultWorkspace(user: UserProfile, createdAt: string): WorkspaceOrg {
  return {
    id: 'ws-murugan',
    name: user.business_name || 'Murugan Agro & Commodities',
    business_type: 'Wholesale Agro Trade',
    gst_number: '33AABCM4821K1Z5',
    address: 'No. 42, Koyambedu Grain Market, Chennai, TN 600092',
    currency: 'INR',
    owner_id: user.id,
    created_at: createdAt,
  };
}

function createDefaultTeamMembers(
  user: UserProfile,
  workspaceId: string,
  hoursAgo: (h: number) => string
): TeamMember[] {
  return [
    {
      id: 'mem-karthik',
      workspace_id: workspaceId,
      name: user.name,
      email: user.email,
      phone: user.phone || '+91 98400 12345',
      role: 'Owner',
      preferred_language: user.preferred_language,
      status: 'Active',
      created_at: hoursAgo(720),
    },
    {
      id: 'mem-priya',
      workspace_id: workspaceId,
      name: 'Priya Sundaram',
      email: 'priya@murugantraders.in',
      phone: '+91 98401 66712',
      role: 'Manager',
      preferred_language: 'en',
      status: 'Active',
      created_at: hoursAgo(360),
    },
    {
      id: 'mem-arjun',
      workspace_id: workspaceId,
      name: 'Arjun Nair',
      email: 'arjun@murugantraders.in',
      phone: '+91 98402 99210',
      role: 'Operator',
      preferred_language: 'hi',
      status: 'Active',
      created_at: hoursAgo(180),
    },
  ];
}

function createDefaultTemplates(
  workspace: WorkspaceOrg,
  hoursAgo: (h: number) => string
): DocumentTemplate[] {
  return [
    {
      id: 'tpl-invoice-std',
      workspace_id: workspace.id,
      name: 'Standard GST Tax Invoice',
      doc_type: 'Invoice',
      company_header: workspace.name,
      tax_id_gst: workspace.gst_number,
      billing_address: workspace.address,
      footer_notes: 'Thank you for your business. Goods once sold are subject to Chennai jurisdiction.',
      terms_and_conditions: 'Payment due within agreed credit period. E-way bill generated upon dispatch.',
      accent_color: '#0D9488',
      show_tax_column: true,
      tax_rate_percent: 5,
      is_default: true,
      created_at: hoursAgo(500),
      updated_at: hoursAgo(500),
    },
    {
      id: 'tpl-po-wholesale',
      workspace_id: workspace.id,
      name: 'Wholesale Purchase Order (PO)',
      doc_type: 'Purchase Order',
      company_header: workspace.name,
      tax_id_gst: workspace.gst_number,
      billing_address: workspace.address,
      footer_notes: 'Please include batch moisture & grain-length test certificate with shipment.',
      terms_and_conditions: 'Delivery at designated warehouse only. Rate locked upon PO acceptance.',
      accent_color: '#0F172A',
      show_tax_column: false,
      tax_rate_percent: 0,
      is_default: false,
      created_at: hoursAgo(400),
      updated_at: hoursAgo(400),
    },
  ];
}

function createDefaultUsage(nowIso: string): UsageMetrics {
  return {
    period_start: nowIso,
    total_requests: 0,
    ai_translations: 2,
    stt_requests: 2,
    tts_requests: 2,
    ai_summaries: 2,
    batch_translations: 0,
    assistant_queries: 0,
    webrtc_calls: 2,
    rate_limited_count: 0,
    estimated_tokens: 4200,
    last_updated_at: nowIso,
  };
}

function createInitialSeed(): DatabaseSchema {
  const now = new Date();
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600 * 1000).toISOString();

  const user: UserProfile = {
    id: 'user-murugan',
    name: 'Karthik Murugan',
    email: 'karthik@murugantraders.in',
    phone: '+91 98400 12345',
    business_name: 'Murugan Agro & Commodities',
    preferred_language: 'ta',
    avatar_url: '/src/assets/images/avatar_merchant_tamil_1795671002652.jpg',
    preferences: {
      preserve_numbers: true,
      auto_speak: true,
      default_consent: true,
      approval_reminders: true,
      theme: 'light',
      push_notifications: false,
    },
    created_at: hoursAgo(720),
  };

  const workspace = createDefaultWorkspace(user, hoursAgo(720));
  const team_members = createDefaultTeamMembers(user, workspace.id, hoursAgo);
  const templates = createDefaultTemplates(workspace, hoursAgo);

  const contacts: Contact[] = [
    {
      id: 'contact-mathumitha',
      user_id: user.id,
      workspace_id: workspace.id,
      linked_user_id: 'user-mathumitha',
      name: 'Mathumitha Sivakumar',
      phone_number: '+91 98412 55321',
      business_name: 'Sivakumar Agro & Spices, Madurai',
      preferred_language: 'en',
      notes: 'Primary spice, turmeric, and pulse trade partner. Direct order routing enabled.',
      avatar_url: '/src/assets/images/avatar_buyer_english_1795671002441.jpg',
      created_at: hoursAgo(540),
    },
    {
      id: 'contact-sharma',
      user_id: user.id,
      workspace_id: workspace.id,
      name: 'Rajesh Sharma',
      phone_number: '+91 98260 44120',
      business_name: 'Sharma Agro Mills, Indore',
      preferred_language: 'hi',
      notes: 'Primary wholesale supplier for Basmati, Sona Masoori, and Sharbati wheat.',
      avatar_url: '/src/assets/images/avatar_supplier_hindi_1795671002241.jpg',
      created_at: hoursAgo(500),
    },
    {
      id: 'contact-ananya',
      user_id: user.id,
      workspace_id: workspace.id,
      name: 'Ananya Deshmukh',
      phone_number: '+91 98450 77318',
      business_name: 'Deccan Retail Procurement, Bengaluru',
      preferred_language: 'en',
      notes: 'Regional supermarket buyer. Requires 30-day credit terms and batch certificates.',
      avatar_url: '/src/assets/images/avatar_buyer_english_1795671002441.jpg',
      created_at: hoursAgo(420),
    },
    {
      id: 'contact-verma',
      user_id: user.id,
      workspace_id: workspace.id,
      name: 'Mahesh Verma',
      phone_number: '+91 97521 89034',
      business_name: 'Verma Packaging & Jute Co., Kanpur',
      preferred_language: 'hi',
      notes: 'Supplies 50kg PP laminated woven sacks with custom branding.',
      created_at: hoursAgo(240),
    },
  ];

  const projects: Project[] = [
    {
      id: 'proj-rice-chennai',
      user_id: user.id,
      workspace_id: workspace.id,
      name: 'Rice Supply — Chennai',
      description: 'Monthly procurement of aged Ponni and Basmati stock for Chennai retail distribution.',
      status: 'Active',
      notes: 'Target landed cost under ₹62/kg for Sona Masoori and ₹94/kg for 1121 Steam Basmati.',
      created_at: hoursAgo(300),
      updated_at: hoursAgo(2),
    },
    {
      id: 'proj-packaging-q4',
      user_id: user.id,
      workspace_id: workspace.id,
      name: 'Q4 Custom Sack Packaging',
      description: '50 kg moisture-barrier bags for wholesale rice dispatch.',
      status: 'Active',
      notes: 'Confirm GSM thickness and printing cylinder charges before PO approval.',
      created_at: hoursAgo(180),
      updated_at: hoursAgo(18),
    },
  ];

  const calls: CallSession[] = [
    {
      id: 'call-101',
      caller_id: user.id,
      workspace_id: workspace.id,
      contact_id: 'contact-sharma',
      contact_name: 'Rajesh Sharma',
      contact_phone: '+91 98260 44120',
      contact_business: 'Sharma Agro Mills, Indore',
      room_code: 'VV-4821',
      started_at: hoursAgo(3),
      ended_at: hoursAgo(2.9),
      duration_seconds: 342,
      call_status: 'completed',
      source_language: 'ta',
      target_language: 'hi',
      consent_transcription: true,
      project_id: 'proj-rice-chennai',
      created_at: hoursAgo(3),
    },
    {
      id: 'call-102',
      caller_id: user.id,
      workspace_id: workspace.id,
      contact_id: 'contact-ananya',
      contact_name: 'Ananya Deshmukh',
      contact_phone: '+91 98450 77318',
      contact_business: 'Deccan Retail Procurement, Bengaluru',
      room_code: 'VV-3190',
      started_at: hoursAgo(26),
      ended_at: hoursAgo(25.88),
      duration_seconds: 418,
      call_status: 'completed',
      source_language: 'ta',
      target_language: 'en',
      consent_transcription: true,
      project_id: 'proj-rice-chennai',
      created_at: hoursAgo(26),
    },
  ];

  const call_transcripts: CallTranscriptSegment[] = [
    {
      id: 'tr-101-1',
      call_id: 'call-101',
      speaker_role: 'caller',
      speaker_name: 'Karthik Murugan',
      source_language: 'ta',
      target_language: 'hi',
      transcript_text: 'வணக்கம் சர்மா ஜி, சென்னை கிடங்கிற்கு 200 மூட்டை 1121 ஸ்டீம் பாஸ்மதி அரிசி விலை என்ன?',
      translated_text: 'नमस्ते शर्मा जी, चेन्नई गोदाम के लिए 200 बोरी 1121 स्टीम बासमती चावल का भाव क्या है?',
      timestamp_seconds: 12,
      latency_ms: 410,
      created_at: hoursAgo(3),
    },
    {
      id: 'tr-101-2',
      call_id: 'call-101',
      speaker_role: 'participant',
      speaker_name: 'Rajesh Sharma',
      source_language: 'hi',
      target_language: 'ta',
      transcript_text: 'मुरुगन जी, 50 किलो बोरी का रेट 92 रुपये प्रति किलो पड़ेगा, 15 दिन के क्रेडिट पर। अगले शुक्रवार तक ट्रक निकल सकता है।',
      translated_text: 'முருகன் ஜி, 50 கிலோ மூட்டை விலை கிலோவுக்கு ₹92 ஆகும், 15 நாள் கடன் காலத்துடன். அடுத்த வெள்ளிக்குள் லாரி அனுப்பலாம்.',
      timestamp_seconds: 38,
      latency_ms: 435,
      created_at: hoursAgo(3),
    },
    {
      id: 'tr-101-3',
      call_id: 'call-101',
      speaker_role: 'caller',
      speaker_name: 'Karthik Murugan',
      source_language: 'ta',
      target_language: 'hi',
      transcript_text: 'சரி, கிலோ ₹90 ஆக குறைத்தால் 200 மூட்டை (10 டன்) உறுதி செய்கிறேன். தரச் சான்றிதழ் அனுப்புங்கள்.',
      translated_text: 'ठीक है, अगर आप भाव ₹90 प्रति किलो कर दें तो मैं 200 बोरी (10 टन) पक्का करता हूँ। कृपया गुणवत्ता प्रमाणपत्र भेजें।',
      timestamp_seconds: 74,
      latency_ms: 390,
      created_at: hoursAgo(3),
    },
    {
      id: 'tr-101-4',
      call_id: 'call-101',
      speaker_role: 'participant',
      speaker_name: 'Rajesh Sharma',
      source_language: 'hi',
      target_language: 'ta',
      transcript_text: '₹90.50 से कम नहीं हो पाएगा। अगर यह मंजूर है तो कल सुबह तक कन्फर्म कर दें।',
      translated_text: '₹90.50-க்குக் கீழே குறைக்க முடியாது. இது சம்மதம் என்றால் நாளை காலைக்குள் உறுதி செய்யுங்கள்.',
      timestamp_seconds: 108,
      latency_ms: 420,
      created_at: hoursAgo(3),
    },
    {
      id: 'tr-102-1',
      call_id: 'call-102',
      speaker_role: 'participant',
      speaker_name: 'Ananya Deshmukh',
      source_language: 'en',
      target_language: 'ta',
      transcript_text: 'We can confirm 3,000 kg of aged Ponni Boiled Rice in 25 kg retail packs at ₹58 per kg delivered to Bengaluru.',
      translated_text: 'பெங்களூரு டெலிவரியுடன் 25 கிலோ சில்லறை மூட்டைகளில் 3,000 கிலோ பழைய பொன்னி புழுங்கல் அரிசியை கிலோ ₹58 விலையில் உறுதி செய்கிறோம்.',
      timestamp_seconds: 22,
      latency_ms: 380,
      created_at: hoursAgo(26),
    },
  ];

  const call_summaries: CallSummary[] = [
    {
      id: 'sum-101',
      call_id: 'call-101',
      summary_text:
        'Karthik Murugan inquired with Rajesh Sharma (Sharma Agro Mills) for 200 bags (10,000 kg / 50 kg per bag) of 1121 Steam Basmati Rice for the Chennai warehouse. Supplier initially quoted ₹92/kg with 15-day credit and dispatch by next Friday. Caller countered at ₹90/kg; supplier offered a final counter of ₹90.50/kg, awaiting caller confirmation by tomorrow morning.',
      structured_summary: {
        main_purpose: 'Price negotiation and dispatch check for 200 bags of 1121 Steam Basmati Rice.',
        discussion_points: [
          'Requested quantity: 200 bags of 50 kg each (10,000 kg total) for Chennai warehouse.',
          'Supplier initial quote: ₹92/kg with 15-day credit terms.',
          'Buyer requested ₹90/kg plus lab quality certificate.',
          'Supplier countered at ₹90.50/kg; dispatch possible by next Friday.',
        ],
        agreements: [
          'Payment term discussed: 15-day credit (pending price confirmation).',
        ],
        pending_questions: [
          'Whether Murugan Agro accepts the counter-offer of ₹90.50/kg by tomorrow morning.',
          'Receipt of moisture and grain-length quality certificate.',
        ],
        conflicts_or_uncertainties: [
          'Unit price is still negotiating: Buyer proposed ₹90/kg vs. Supplier final quote ₹90.50/kg.',
          'Exact dispatch date is conditional on morning confirmation.',
        ],
      },
      approval_status: 'AI Draft',
      approved_by: null,
      approved_at: null,
      revision_history: [
        {
          timestamp: hoursAgo(2.89),
          actor: 'VyaparVoice AI',
          from_status: null,
          to_status: 'AI Draft',
          note: 'Initial post-call business extraction generated.',
        },
      ],
      created_at: hoursAgo(2.89),
      updated_at: hoursAgo(2.89),
    },
    {
      id: 'sum-102',
      call_id: 'call-102',
      summary_text:
        'Ananya Deshmukh (Deccan Retail Procurement) confirmed an order for 3,000 kg of Aged Ponni Boiled Rice packed in 25 kg retail sacks at ₹58/kg delivered to Bengaluru, totaling ₹1,74,000 on 30-day credit terms.',
      structured_summary: {
        main_purpose: 'Order confirmation for Aged Ponni Boiled Rice retail dispatch to Bengaluru.',
        discussion_points: [
          'Packaging specified as 25 kg retail sacks (120 sacks total).',
          'Delivered price agreed at ₹58/kg to Bengaluru warehouse.',
        ],
        agreements: [
          'Confirmed order of 3,000 kg at ₹58/kg (Total ₹1,74,000).',
          '30-day credit payment terms approved.',
        ],
        pending_questions: [],
        conflicts_or_uncertainties: [],
      },
      approval_status: 'Approved',
      approved_by: 'Karthik Murugan',
      approved_at: hoursAgo(24),
      revision_history: [
        {
          timestamp: hoursAgo(25.85),
          actor: 'VyaparVoice AI',
          from_status: null,
          to_status: 'AI Draft',
          note: 'Initial post-call business extraction generated.',
        },
        {
          timestamp: hoursAgo(24),
          actor: 'Karthik Murugan',
          from_status: 'AI Draft',
          to_status: 'Approved',
          note: 'Verified quantity, ₹58/kg delivered rate, and linked to Rice Supply — Chennai.',
        },
      ],
      created_at: hoursAgo(25.85),
      updated_at: hoursAgo(24),
    },
  ];

  const business_records: BusinessRecord[] = [
    {
      id: 'rec-101',
      user_id: user.id,
      workspace_id: workspace.id,
      call_id: 'call-101',
      project_id: 'proj-rice-chennai',
      record_type: 'Quote',
      title: '1121 Steam Basmati Rice — 200 Bags Quote',
      product_name: '1121 Steam Basmati Rice',
      product_specifications: '50 kg bags, moisture & quality certificate requested',
      quantity: 10000,
      unit: 'kg',
      unit_price: 90.5,
      currency: 'INR',
      total_amount: 905000,
      delivery_date: 'Next Friday (tentative)',
      payment_terms: '15 days credit',
      business_status: 'Negotiating',
      approval_status: 'AI Draft',
      uncertainty_notes: 'Price not yet finalized: ₹90/kg requested vs. ₹90.50/kg quoted by supplier.',
      created_at: hoursAgo(2.89),
      updated_at: hoursAgo(2.89),
    },
    {
      id: 'rec-102',
      user_id: user.id,
      workspace_id: workspace.id,
      call_id: 'call-102',
      project_id: 'proj-rice-chennai',
      record_type: 'Order',
      title: 'Aged Ponni Boiled Rice — Bengaluru Order',
      product_name: 'Aged Ponni Boiled Rice',
      product_specifications: '25 kg retail packs, Bengaluru delivery',
      quantity: 3000,
      unit: 'kg',
      unit_price: 58,
      currency: 'INR',
      total_amount: 174000,
      delivery_date: '2026-11-30',
      payment_terms: '30 days credit',
      business_status: 'Ordered',
      approval_status: 'Approved',
      uncertainty_notes: '',
      created_at: hoursAgo(25.85),
      updated_at: hoursAgo(24),
    },
  ];

  const project_call_links: ProjectCallLink[] = [
    {
      id: 'link-1',
      project_id: 'proj-rice-chennai',
      call_id: 'call-101',
      created_at: hoursAgo(2.89),
    },
    {
      id: 'link-2',
      project_id: 'proj-rice-chennai',
      call_id: 'call-102',
      created_at: hoursAgo(25),
    },
  ];

  const action_items: ActionItem[] = [
    {
      id: 'act-1',
      call_id: 'call-101',
      project_id: 'proj-rice-chennai',
      workspace_id: workspace.id,
      title: 'Confirm ₹90.50/kg Basmati rate by tomorrow morning',
      description: 'Review ₹90.50/kg counter-offer with Chennai retail margin before 10:00 AM.',
      assigned_to: 'Karthik Murugan',
      due_date: '2026-11-26',
      status: 'Open',
      created_at: hoursAgo(2.89),
    },
    {
      id: 'act-2',
      call_id: 'call-101',
      project_id: 'proj-rice-chennai',
      workspace_id: workspace.id,
      title: 'Collect grain quality & moisture certificate',
      description: 'Follow up with Sharma Agro Mills for batch lab report.',
      assigned_to: 'Rajesh Sharma',
      due_date: '2026-11-26',
      status: 'Open',
      created_at: hoursAgo(2.89),
    },
    {
      id: 'act-3',
      call_id: 'call-102',
      project_id: 'proj-rice-chennai',
      workspace_id: workspace.id,
      title: 'Prepare 120 × 25 kg Ponni dispatch invoice',
      description: 'Include batch certificate for Deccan Retail Bengaluru.',
      assigned_to: 'Karthik Murugan',
      due_date: '2026-11-29',
      status: 'Done',
      created_at: hoursAgo(24),
    },
  ];

  const audit_logs: AuditLogEntry[] = [
    {
      id: 'aud-1',
      workspace_id: workspace.id,
      timestamp: hoursAgo(24),
      actor_name: user.name,
      actor_role: 'Owner',
      action: 'summary.approved',
      resource_type: 'CallSummary',
      resource_id: 'sum-102',
      details: 'Approved order summary for Aged Ponni Boiled Rice (₹1,74,000) with Ananya Deshmukh.',
    },
    {
      id: 'aud-2',
      workspace_id: workspace.id,
      timestamp: hoursAgo(2.89),
      actor_name: 'VyaparVoice AI',
      actor_role: 'Operator',
      action: 'summary.generated',
      resource_type: 'CallSummary',
      resource_id: 'sum-101',
      details: 'Generated AI draft summary and Quote record for 1121 Steam Basmati Rice (₹9,05,000).',
    },
  ];

  const secondSeed = createSecondUserSeed(hoursAgo);

  return {
    users: [user, secondSeed.user],
    workspaces: [workspace, secondSeed.workspace],
    team_members: [...team_members, ...secondSeed.team_members],
    contacts: [...contacts, ...secondSeed.contacts],
    projects: [...projects, ...secondSeed.projects],
    calls: [...calls, ...secondSeed.calls],
    call_transcripts: [...call_transcripts, ...secondSeed.call_transcripts],
    call_summaries: [...call_summaries, ...secondSeed.call_summaries],
    business_records: [...business_records, ...secondSeed.business_records],
    project_call_links: [...project_call_links, ...secondSeed.project_call_links],
    action_items: [...action_items, ...secondSeed.action_items],
    notifications: [],
    templates: [...templates, ...secondSeed.templates],
    audit_logs: [...audit_logs, ...secondSeed.audit_logs],
    usage_metrics: createDefaultUsage(now.toISOString()),
  };
}

function createSecondUserSeed(hoursAgo: (h: number) => string) {
  const user: UserProfile = {
    id: 'user-mathumitha',
    name: 'Mathumitha Sivakumar',
    email: 'mathumitha@sivakumaragro.in',
    phone: '+91 98412 55321',
    business_name: 'Sivakumar Agro & Spices',
    preferred_language: 'en',
    avatar_url: '/src/assets/images/avatar_buyer_english_1795671002441.jpg',
    preferences: {
      preserve_numbers: true,
      auto_speak: true,
      default_consent: true,
      approval_reminders: true,
      theme: 'light',
      push_notifications: false,
    },
    created_at: hoursAgo(650),
  };

  const workspace: WorkspaceOrg = {
    id: 'ws-mathumitha',
    name: 'Sivakumar Agro & Spices',
    business_type: 'Wholesale Spice & Agro Supply',
    gst_number: '33AABCS7712M1Z2',
    address: 'No. 18, Gandhi Market Spice Yard, Madurai, TN 625001',
    currency: 'INR',
    owner_id: user.id,
    created_at: hoursAgo(650),
  };

  const team_members: TeamMember[] = [
    {
      id: 'mem-mathumitha',
      workspace_id: workspace.id,
      name: user.name,
      email: user.email,
      phone: user.phone || '+91 98412 55321',
      role: 'Owner',
      preferred_language: user.preferred_language,
      status: 'Active',
      created_at: hoursAgo(650),
    },
    {
      id: 'mem-senthil',
      workspace_id: workspace.id,
      name: 'Senthil Kumar',
      email: 'senthil@sivakumaragro.in',
      phone: '+91 98413 44019',
      role: 'Manager',
      preferred_language: 'ta',
      status: 'Active',
      created_at: hoursAgo(300),
    },
  ];

  const templates: DocumentTemplate[] = [
    {
      id: 'tpl-mathu-invoice',
      workspace_id: workspace.id,
      name: 'Sivakumar GST Tax Invoice',
      doc_type: 'Invoice',
      company_header: workspace.name,
      tax_id_gst: workspace.gst_number,
      billing_address: workspace.address,
      footer_notes: 'Thank you for trading with Sivakumar Agro & Spices, Madurai.',
      terms_and_conditions: 'Payment due within 15 days of delivery.',
      accent_color: '#0D9488',
      show_tax_column: true,
      tax_rate_percent: 5,
      is_default: true,
      created_at: hoursAgo(400),
      updated_at: hoursAgo(400),
    },
  ];

  const contacts: Contact[] = [
    {
      id: 'contact-karthik-for-mathu',
      user_id: user.id,
      workspace_id: workspace.id,
      linked_user_id: 'user-murugan',
      name: 'Karthik Murugan',
      phone_number: '+91 98400 12345',
      business_name: 'Murugan Agro & Commodities, Chennai',
      preferred_language: 'ta',
      notes: 'Primary wholesale buyer in Chennai. Direct order routing enabled.',
      avatar_url: '/src/assets/images/avatar_merchant_tamil_1795671002652.jpg',
      created_at: hoursAgo(500),
    },
    {
      id: 'contact-vikram-rajkot',
      user_id: user.id,
      workspace_id: workspace.id,
      name: 'Vikram Patel',
      phone_number: '+91 98250 31109',
      business_name: 'Patel Cold Storage, Rajkot',
      preferred_language: 'hi',
      notes: 'Cumin and coriander bulk warehousing partner.',
      created_at: hoursAgo(320),
    },
  ];

  const projects: Project[] = [
    {
      id: 'proj-mathu-chennai',
      user_id: user.id,
      workspace_id: workspace.id,
      name: 'Chennai Wholesale Supply — Murugan Agro',
      description: 'Approved wholesale spice & turmeric supply orders for Karthik Murugan.',
      status: 'Active',
      notes: 'Dispatch within stipulated delivery timeline with moisture certificate.',
      created_at: hoursAgo(280),
      updated_at: hoursAgo(4),
    },
    {
      id: 'proj-mathu-spices',
      user_id: user.id,
      workspace_id: workspace.id,
      name: 'Rajkot Jeera & Coriander Lot',
      description: 'Seasonal cumin and whole coriander procurement from Gujarat.',
      status: 'Active',
      notes: 'Verify 99% machine-cleaned grade before dispatch.',
      created_at: hoursAgo(160),
      updated_at: hoursAgo(12),
    },
  ];

  const calls: CallSession[] = [
    {
      id: 'call-201',
      caller_id: user.id,
      workspace_id: workspace.id,
      contact_id: 'contact-karthik-for-mathu',
      contact_name: 'Karthik Murugan',
      contact_phone: '+91 98400 12345',
      contact_business: 'Murugan Agro & Commodities, Chennai',
      room_code: 'VV-6240',
      started_at: hoursAgo(5),
      ended_at: hoursAgo(4.9),
      duration_seconds: 295,
      call_status: 'completed',
      source_language: 'en',
      target_language: 'ta',
      consent_transcription: true,
      project_id: 'proj-mathu-chennai',
      topic: 'Salem Turmeric Finger 500 kg supply confirmation',
      created_at: hoursAgo(5),
    },
    {
      id: 'call-202',
      caller_id: user.id,
      workspace_id: workspace.id,
      contact_id: 'contact-vikram-rajkot',
      contact_name: 'Vikram Patel',
      contact_phone: '+91 98250 31109',
      contact_business: 'Patel Cold Storage, Rajkot',
      room_code: 'VV-7315',
      started_at: hoursAgo(19),
      ended_at: hoursAgo(18.9),
      duration_seconds: 360,
      call_status: 'completed',
      source_language: 'en',
      target_language: 'hi',
      consent_transcription: true,
      project_id: 'proj-mathu-spices',
      topic: 'Jeera Cumin Seeds 1,200 kg rate check',
      created_at: hoursAgo(19),
    },
  ];

  const call_transcripts: CallTranscriptSegment[] = [
    {
      id: 'tr-201-1',
      call_id: 'call-201',
      speaker_role: 'caller',
      speaker_name: 'Mathumitha Sivakumar',
      source_language: 'en',
      target_language: 'ta',
      transcript_text: 'Hi Karthik, we have 500 kg of Salem Turmeric Finger graded and ready at ₹142 per kg.',
      translated_text: 'வணக்கம் கார்த்திக், எங்களிடம் 500 கிலோ சேலம் மஞ்சள் விரல் தரம் பிரிக்கப்பட்டு கிலோ ₹142 விலையில் தயாராக உள்ளது.',
      timestamp_seconds: 15,
      latency_ms: 370,
      created_at: hoursAgo(5),
    },
    {
      id: 'tr-201-2',
      call_id: 'call-201',
      speaker_role: 'participant',
      speaker_name: 'Karthik Murugan',
      source_language: 'ta',
      target_language: 'en',
      transcript_text: 'நல்லது மதுமிதா, 500 கிலோ ₹142 விலைக்கு உறுதி செய்கிறோம். நாளைக்குள் அனுப்புங்கள்.',
      translated_text: 'Great Mathumitha, we confirm 500 kg at ₹142 per kg. Please dispatch by tomorrow.',
      timestamp_seconds: 44,
      latency_ms: 390,
      created_at: hoursAgo(5),
    },
    {
      id: 'tr-202-1',
      call_id: 'call-202',
      speaker_role: 'participant',
      speaker_name: 'Vikram Patel',
      source_language: 'hi',
      target_language: 'en',
      transcript_text: '1,200 किलो मशीन क्लीन जीरा ₹265 प्रति किलो के भाव से मिल जाएगा।',
      translated_text: '1,200 kg of machine-cleaned cumin seeds is available at ₹265 per kg.',
      timestamp_seconds: 28,
      latency_ms: 405,
      created_at: hoursAgo(19),
    },
  ];

  const call_summaries: CallSummary[] = [
    {
      id: 'sum-201',
      call_id: 'call-201',
      summary_text:
        'Mathumitha Sivakumar confirmed supply of 500 kg Salem Turmeric Finger at ₹142/kg (Total ₹71,000) to Karthik Murugan (Murugan Agro & Commodities) for dispatch by tomorrow.',
      structured_summary: {
        main_purpose: 'Confirm 500 kg Salem Turmeric Finger dispatch to Murugan Agro.',
        discussion_points: [
          '500 kg Salem Turmeric Finger ready at ₹142/kg.',
          'Buyer requested dispatch by tomorrow.',
        ],
        agreements: [
          'Confirmed 500 kg at ₹142/kg (Total ₹71,000).',
        ],
        pending_questions: [],
        conflicts_or_uncertainties: [],
      },
      approval_status: 'Approved',
      approved_by: 'Mathumitha Sivakumar',
      approved_at: hoursAgo(4.5),
      revision_history: [
        {
          timestamp: hoursAgo(4.8),
          actor: 'VyaparVoice AI',
          from_status: null,
          to_status: 'AI Draft',
          note: 'Initial post-call business extraction generated.',
        },
        {
          timestamp: hoursAgo(4.5),
          actor: 'Mathumitha Sivakumar',
          from_status: 'AI Draft',
          to_status: 'Approved',
          note: 'Approved Salem Turmeric Finger dispatch to Chennai.',
        },
      ],
      created_at: hoursAgo(4.8),
      updated_at: hoursAgo(4.5),
    },
    {
      id: 'sum-202',
      call_id: 'call-202',
      summary_text:
        'Vikram Patel (Patel Cold Storage, Rajkot) quoted 1,200 kg of machine-cleaned Jeera Cumin Seeds at ₹265/kg (Total ₹3,18,000). Awaiting approval.',
      structured_summary: {
        main_purpose: 'Rate quote for 1,200 kg machine-cleaned Jeera Cumin Seeds.',
        discussion_points: [
          'Quoted 1,200 kg at ₹265/kg ex-Rajkot.',
        ],
        agreements: [],
        pending_questions: ['Confirm transport carrier and payment schedule.'],
        conflicts_or_uncertainties: ['Dispatch date not yet finalized.'],
      },
      approval_status: 'AI Draft',
      approved_by: null,
      approved_at: null,
      revision_history: [
        {
          timestamp: hoursAgo(18.8),
          actor: 'VyaparVoice AI',
          from_status: null,
          to_status: 'AI Draft',
          note: 'Initial post-call business extraction generated.',
        },
      ],
      created_at: hoursAgo(18.8),
      updated_at: hoursAgo(18.8),
    },
  ];

  const business_records: BusinessRecord[] = [
    {
      id: 'rec-201',
      user_id: user.id,
      workspace_id: workspace.id,
      call_id: 'call-201',
      project_id: 'proj-mathu-chennai',
      record_type: 'Order',
      title: 'Salem Turmeric Finger — 500 kg',
      product_name: 'Salem Turmeric Finger',
      product_specifications: 'Polished whole finger, single-sorted lot',
      quantity: 500,
      unit: 'kg',
      unit_price: 142,
      currency: 'INR',
      total_amount: 71000,
      delivery_date: '2026-11-29',
      payment_terms: '15 days credit',
      business_status: 'Ordered',
      approval_status: 'Approved',
      uncertainty_notes: '',
      created_at: hoursAgo(4.8),
      updated_at: hoursAgo(4.5),
    },
    {
      id: 'rec-202',
      user_id: user.id,
      workspace_id: workspace.id,
      call_id: 'call-202',
      project_id: 'proj-mathu-spices',
      record_type: 'Quote',
      title: 'Jeera Cumin Seeds — 1,200 kg Quote',
      product_name: 'Jeera Cumin Seeds (99% Machine Cleaned)',
      product_specifications: '25 kg PP bags, Rajkot origin',
      quantity: 1200,
      unit: 'kg',
      unit_price: 265,
      currency: 'INR',
      total_amount: 318000,
      delivery_date: 'Next week (tentative)',
      payment_terms: 'Advance 20%, balance on BL',
      business_status: 'Proposed',
      approval_status: 'AI Draft',
      uncertainty_notes: 'Carrier and exact dispatch date pending confirmation.',
      created_at: hoursAgo(18.8),
      updated_at: hoursAgo(18.8),
    },
  ];

  const project_call_links: ProjectCallLink[] = [
    {
      id: 'link-m1',
      project_id: 'proj-mathu-chennai',
      call_id: 'call-201',
      created_at: hoursAgo(4.8),
    },
    {
      id: 'link-m2',
      project_id: 'proj-mathu-spices',
      call_id: 'call-202',
      created_at: hoursAgo(18.8),
    },
  ];

  const action_items: ActionItem[] = [
    {
      id: 'act-m1',
      call_id: 'call-202',
      project_id: 'proj-mathu-spices',
      workspace_id: workspace.id,
      title: 'Confirm Rajkot Jeera transport truck rate',
      description: 'Check freight quote for 1,200 kg from Rajkot to Madurai.',
      assigned_to: 'Mathumitha Sivakumar',
      due_date: '2026-11-29',
      status: 'Open',
      created_at: hoursAgo(18.8),
    },
  ];

  const audit_logs: AuditLogEntry[] = [
    {
      id: 'aud-m1',
      workspace_id: workspace.id,
      timestamp: hoursAgo(4.5),
      actor_name: user.name,
      actor_role: 'Owner',
      action: 'summary.approved',
      resource_type: 'CallSummary',
      resource_id: 'sum-201',
      details: 'Approved Salem Turmeric Finger supply order (₹71,000) for Karthik Murugan.',
    },
  ];

  return {
    user,
    workspace,
    team_members,
    templates,
    contacts,
    projects,
    calls,
    call_transcripts,
    call_summaries,
    business_records,
    project_call_links,
    action_items,
    audit_logs,
  };
}

function migrateDbIfNeeded(raw: Partial<DatabaseSchema>): DatabaseSchema {
  const now = new Date();
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600 * 1000).toISOString();
  const seed = createInitialSeed();
  const secondSeed = createSecondUserSeed(hoursAgo);

  const users = Array.isArray(raw.users) && raw.users.length > 0 ? [...raw.users] : [...seed.users];
  const primaryUser = users[0];

  const workspaces =
    Array.isArray(raw.workspaces) && raw.workspaces.length > 0
      ? [...raw.workspaces]
      : [createDefaultWorkspace(primaryUser, primaryUser.created_at || hoursAgo(720))];
  const primaryWs = workspaces[0];

  const team_members =
    Array.isArray(raw.team_members) && raw.team_members.length > 0
      ? [...raw.team_members]
      : createDefaultTeamMembers(primaryUser, primaryWs.id, hoursAgo);

  const templates =
    Array.isArray(raw.templates) && raw.templates.length > 0
      ? [...raw.templates]
      : createDefaultTemplates(primaryWs, hoursAgo);

  const contacts: Contact[] = (raw.contacts ?? seed.contacts).map((c) => ({
    ...c,
    workspace_id: c.workspace_id || primaryWs.id,
  }));

  const projects: Project[] = (raw.projects ?? seed.projects).map((p) => ({
    ...p,
    workspace_id: p.workspace_id || primaryWs.id,
  }));

  const calls: CallSession[] = (raw.calls ?? seed.calls).map((c) => ({
    ...c,
    workspace_id: c.workspace_id || primaryWs.id,
  }));

  const call_transcripts = [...(raw.call_transcripts ?? seed.call_transcripts)];
  const call_summaries = [...(raw.call_summaries ?? seed.call_summaries)];

  const business_records: BusinessRecord[] = (raw.business_records ?? seed.business_records).map((r) => ({
    ...r,
    workspace_id: r.workspace_id || primaryWs.id,
  }));

  const project_call_links = [...(raw.project_call_links ?? seed.project_call_links)];

  const action_items: ActionItem[] = (raw.action_items ?? seed.action_items).map((a) => ({
    ...a,
    workspace_id: a.workspace_id || primaryWs.id,
  }));

  const notifications = Array.isArray(raw.notifications) ? [...raw.notifications] : [];
  const audit_logs = Array.isArray(raw.audit_logs) ? [...raw.audit_logs] : [...seed.audit_logs];
  const usage_metrics = raw.usage_metrics ?? createDefaultUsage(now.toISOString());

  // Idempotently ensure second MVP user (Mathumitha Sivakumar) and reciprocal contacts exist
  if (!users.some((u) => u.id === secondSeed.user.id)) {
    users.push(secondSeed.user);
  }
  if (!workspaces.some((w) => w.id === secondSeed.workspace.id)) {
    workspaces.push(secondSeed.workspace);
  }
  for (const m of secondSeed.team_members) {
    if (!team_members.some((existing) => existing.id === m.id)) {
      team_members.push(m);
    }
  }
  for (const t of secondSeed.templates) {
    if (!templates.some((existing) => existing.id === t.id)) {
      templates.push(t);
    }
  }
  // Ensure Mathumitha is in Karthik's contacts
  if (!contacts.some((c) => c.workspace_id === primaryWs.id && (c.linked_user_id === 'user-mathumitha' || c.name.toLowerCase().includes('mathumitha')))) {
    contacts.unshift({
      id: 'contact-mathumitha',
      user_id: primaryUser.id,
      workspace_id: primaryWs.id,
      linked_user_id: 'user-mathumitha',
      name: 'Mathumitha Sivakumar',
      phone_number: '+91 98412 55321',
      business_name: 'Sivakumar Agro & Spices, Madurai',
      preferred_language: 'en',
      notes: 'Primary spice, turmeric, and pulse trade partner. Direct order routing enabled.',
      avatar_url: '/src/assets/images/avatar_buyer_english_1795671002441.jpg',
      created_at: hoursAgo(540),
    });
  }
  // Ensure Mathumitha's seeded contacts, projects, calls, transcripts, summaries, records, action items exist
  for (const c of secondSeed.contacts) {
    if (!contacts.some((existing) => existing.id === c.id)) {
      contacts.push(c);
    }
  }
  for (const p of secondSeed.projects) {
    if (!projects.some((existing) => existing.id === p.id)) {
      projects.push(p);
    }
  }
  for (const c of secondSeed.calls) {
    if (!calls.some((existing) => existing.id === c.id)) {
      calls.push(c);
    }
  }
  for (const tr of secondSeed.call_transcripts) {
    if (!call_transcripts.some((existing) => existing.id === tr.id)) {
      call_transcripts.push(tr);
    }
  }
  for (const s of secondSeed.call_summaries) {
    if (!call_summaries.some((existing) => existing.id === s.id)) {
      call_summaries.push(s);
    }
  }
  for (const r of secondSeed.business_records) {
    if (!business_records.some((existing) => existing.id === r.id)) {
      business_records.push(r);
    }
  }
  for (const l of secondSeed.project_call_links) {
    if (!project_call_links.some((existing) => existing.id === l.id)) {
      project_call_links.push(l);
    }
  }
  for (const a of secondSeed.action_items) {
    if (!action_items.some((existing) => existing.id === a.id)) {
      action_items.push(a);
    }
  }
  for (const aud of secondSeed.audit_logs) {
    if (!audit_logs.some((existing) => existing.id === aud.id)) {
      audit_logs.push(aud);
    }
  }

  return {
    users,
    workspaces,
    team_members,
    contacts,
    projects,
    calls,
    call_transcripts,
    call_summaries,
    business_records,
    project_call_links,
    action_items,
    notifications,
    templates,
    audit_logs,
    usage_metrics,
  };
}

let cachedDb: DatabaseSchema | null = null;

export function readDb(): DatabaseSchema {
  if (cachedDb) {
    return cachedDb;
  }
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(RECORDINGS_DIR)) {
    fs.mkdirSync(RECORDINGS_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_FILE)) {
    const seed = createInitialSeed();
    writeDb(seed);
    cachedDb = seed;
    return cachedDb;
  }
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<DatabaseSchema>;
    const migrated = migrateDbIfNeeded(parsed);
    cachedDb = migrated;
    return cachedDb;
  } catch {
    const seed = createInitialSeed();
    writeDb(seed);
    cachedDb = seed;
    return cachedDb;
  }
}

export function writeDb(db: DatabaseSchema): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpFile = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf-8');
  fs.renameSync(tmpFile, DB_FILE);
  cachedDb = db;
}

export function createId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function appendAuditLog(
  db: DatabaseSchema,
  entry: {
    workspace_id: string;
    actor_name: string;
    actor_role: UserRole;
    action: string;
    resource_type: string;
    resource_id: string;
    details: string;
  }
): AuditLogEntry {
  const item: AuditLogEntry = {
    id: createId('aud'),
    timestamp: new Date().toISOString(),
    ...entry,
  };
  db.audit_logs.unshift(item);
  if (db.audit_logs.length > 500) {
    db.audit_logs = db.audit_logs.slice(0, 500);
  }
  return item;
}

export function trackUsage(
  db: DatabaseSchema,
  metric: keyof Pick<
    UsageMetrics,
    | 'total_requests'
    | 'ai_translations'
    | 'stt_requests'
    | 'tts_requests'
    | 'ai_summaries'
    | 'batch_translations'
    | 'assistant_queries'
    | 'webrtc_calls'
    | 'rate_limited_count'
  >,
  amount = 1,
  estimatedTokens = 0
): void {
  if (!db.usage_metrics) {
    db.usage_metrics = createDefaultUsage(new Date().toISOString());
  }
  db.usage_metrics[metric] = (db.usage_metrics[metric] ?? 0) + amount;
  db.usage_metrics.estimated_tokens = (db.usage_metrics.estimated_tokens ?? 0) + estimatedTokens;
  db.usage_metrics.last_updated_at = new Date().toISOString();
}
