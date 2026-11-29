export type SupportedLanguage = 'en' | 'ta' | 'hi';
export type LanguageOrAuto = SupportedLanguage | 'auto';

export type ApprovalStatus =
  | 'AI Draft'
  | 'Under Review'
  | 'Approved'
  | 'Edited After Approval';

export type BusinessStatus =
  | 'Discussed'
  | 'Proposed'
  | 'Negotiating'
  | 'Agreed'
  | 'Ordered'
  | 'Delivered'
  | 'Cancelled';

export type CallStatus = 'scheduled' | 'active' | 'completed' | 'cancelled';

export type FulfillmentStatus = 'awaiting_delivery' | 'delivered_by_seller' | 'completed';

export type UserRole = 'Owner' | 'Manager' | 'Operator' | 'Viewer';

export interface UserPreferences {
  preserve_numbers: boolean;
  auto_speak: boolean;
  default_consent: boolean;
  approval_reminders: boolean;
  theme?: 'light' | 'dark';
  push_notifications?: boolean;
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  phone?: string;
  business_name: string;
  preferred_language: SupportedLanguage;
  avatar_url?: string;
  preferences?: UserPreferences;
  created_at: string;
}

export interface AvailableUserSummary {
  id: string;
  name: string;
  email: string;
  business_name: string;
  preferred_language: SupportedLanguage;
  avatar_url?: string;
}

export interface WorkspaceOrg {
  id: string;
  name: string;
  business_type: string;
  gst_number: string;
  address: string;
  currency: string;
  owner_id: string;
  created_at: string;
}

export interface TeamMember {
  id: string;
  workspace_id: string;
  name: string;
  email: string;
  phone: string;
  role: UserRole;
  preferred_language: SupportedLanguage;
  status: 'Active' | 'Invited';
  created_at: string;
}

export interface Contact {
  id: string;
  user_id: string;
  workspace_id?: string;
  linked_user_id?: string | null;
  name: string;
  phone_number: string;
  business_name: string;
  preferred_language: SupportedLanguage;
  notes: string;
  avatar_url?: string;
  created_at: string;
}

export interface Project {
  id: string;
  user_id: string;
  workspace_id?: string;
  name: string;
  description: string;
  status: 'Active' | 'On Hold' | 'Completed';
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface CallSession {
  id: string;
  caller_id: string;
  caller_name?: string;
  workspace_id?: string;
  participant_user_id?: string | null;
  participant_workspace_id?: string | null;
  contact_id: string | null;
  contact_name: string;
  contact_phone: string;
  contact_business: string;
  room_code: string;
  started_at: string;
  ended_at: string | null;
  scheduled_at?: string | null;
  reminder_minutes?: number | null;
  duration_seconds: number;
  call_status: CallStatus;
  source_language: SupportedLanguage;
  target_language: SupportedLanguage;
  auto_detect_language?: boolean;
  consent_transcription: boolean;
  project_id: string | null;
  topic?: string;
  recording_url?: string | null;
  recording_duration_seconds?: number | null;
  participant_recording_url?: string | null;
  participant_recording_duration_seconds?: number | null;
  created_at: string;
}

export interface CallTranscriptSegment {
  id: string;
  call_id: string;
  speaker_role: 'caller' | 'participant';
  speaker_name: string;
  source_language: SupportedLanguage;
  target_language: SupportedLanguage;
  detected_language?: SupportedLanguage;
  transcript_text: string;
  translated_text: string;
  timestamp_seconds: number;
  latency_ms: number;
  created_at: string;
}

export interface StructuredSummary {
  main_purpose: string;
  discussion_points: string[];
  agreements: string[];
  pending_questions: string[];
  conflicts_or_uncertainties: string[];
}

export interface ApprovalHistoryEntry {
  timestamp: string;
  actor: string;
  from_status: ApprovalStatus | null;
  to_status: ApprovalStatus;
  note: string;
}

export interface CallSummary {
  id: string;
  call_id: string;
  summary_text: string;
  structured_summary: StructuredSummary;
  approval_status: ApprovalStatus;
  approved_by: string | null;
  approved_at: string | null;
  revision_history: ApprovalHistoryEntry[];
  created_at: string;
  updated_at: string;
}

export interface BusinessRecord {
  id: string;
  user_id: string;
  workspace_id?: string;
  call_id: string;
  project_id: string | null;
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
  approval_status: ApprovalStatus;
  uncertainty_notes: string;
  fulfillment_group_id?: string;
  fulfillment_status?: FulfillmentStatus;
  buyer_user_id?: string;
  buyer_name?: string;
  seller_user_id?: string;
  seller_name?: string;
  seller_delivered_at?: string | null;
  buyer_confirmed_at?: string | null;
  reference_number?: string;
  bill_generated_at?: string | null;
  seller_priced_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ActionItem {
  id: string;
  call_id: string;
  project_id: string | null;
  workspace_id?: string;
  title: string;
  description: string;
  assigned_to: string;
  due_date: string;
  status: 'Open' | 'Done';
  created_at: string;
}

export interface TradeNotification {
  id: string;
  user_id: string;
  workspace_id: string;
  type: 'order_to_deliver' | 'order_awaiting_receipt' | 'order_delivered' | 'order_completed';
  title: string;
  message: string;
  fulfillment_group_id: string;
  project_id: string | null;
  call_id: string | null;
  read: boolean;
  created_at: string;
}

export interface ProjectCallLink {
  id: string;
  project_id: string;
  call_id: string;
  created_at: string;
}

export interface DocumentTemplate {
  id: string;
  workspace_id: string;
  name: string;
  doc_type: 'Invoice' | 'Purchase Order' | 'Quotation';
  company_header: string;
  tax_id_gst: string;
  billing_address: string;
  footer_notes: string;
  terms_and_conditions: string;
  accent_color: string;
  show_tax_column: boolean;
  tax_rate_percent: number;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface AuditLogEntry {
  id: string;
  workspace_id: string;
  timestamp: string;
  actor_name: string;
  actor_role: UserRole;
  action: string;
  resource_type: string;
  resource_id: string;
  details: string;
}

export interface UsageMetrics {
  period_start: string;
  total_requests: number;
  ai_translations: number;
  stt_requests: number;
  tts_requests: number;
  ai_summaries: number;
  batch_translations: number;
  assistant_queries: number;
  webrtc_calls: number;
  rate_limited_count: number;
  estimated_tokens: number;
  last_updated_at: string;
}

export interface RateLimitSnapshot {
  general_limit: number;
  general_remaining: number;
  ai_limit: number;
  ai_remaining: number;
  reset_in_seconds: number;
}

export interface CallDetailsResponse {
  call: CallSession;
  contact: Contact | null;
  project: Project | null;
  transcripts: CallTranscriptSegment[];
  summary: CallSummary | null;
  records: BusinessRecord[];
  action_items: ActionItem[];
}

export interface WorkspaceBootstrap {
  user: UserProfile;
  available_users: AvailableUserSummary[];
  workspaces: WorkspaceOrg[];
  active_workspace: WorkspaceOrg;
  team_members: TeamMember[];
  active_member: TeamMember;
  contacts: Contact[];
  projects: Project[];
  calls: CallSession[];
  summaries: CallSummary[];
  records: BusinessRecord[];
  action_items: ActionItem[];
  notifications: TradeNotification[];
  project_call_links: ProjectCallLink[];
  templates: DocumentTemplate[];
  audit_logs: AuditLogEntry[];
  usage_metrics: UsageMetrics;
  rate_limit: RateLimitSnapshot;
}
