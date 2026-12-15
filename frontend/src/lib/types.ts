// Shapes of the Argus API, as the backend returns them.

export type Source = "gmail" | "whatsapp" | "sms" | "calendar";
export type Tier = "vip" | "team" | "other";
export type Emotion = "neutral" | "warm" | "concerned" | "celebratory";
export type AvatarStyle = "hologram" | "minimal" | "2d";
export type Theme = "dark" | "light" | "system";

export interface Hours {
  start: string;
  end: string;
}

export interface VoicePrefs {
  /** "auto" is the best engine the server has a key for; "browser" is this device's own voice. */
  provider: "auto" | "browser" | "elevenlabs" | "openai";
  /** The voice within the chosen engine; empty for its default. */
  voice_id: string;
  muted: boolean;
  hands_free: boolean;
  rate?: number;
}

export interface Prefs {
  working_hours: Hours;
  working_days: number[];
  focus_preference: "morning" | "afternoon" | "evening";
  quiet_hours: Hours;
  brief_time: string;
  voice: VoicePrefs;
  avatar_style: AvatarStyle;
  theme: Theme;
  reduced_motion?: boolean;
  energy_checkin_times: string[];
  importance_weights: { vip: number; team: number; other: number };
  confirmed_channels: string[];
  onboarding_step: number;
  onboarded: boolean;
  /** Argus's face: the built-in portrait, or the owner's own picture drawn in its style. */
  face?: "builtin" | "photo";
  /** Set by the server when a picture is saved; part of its address, so a new one is never served stale. */
  face_version?: string;
  retention_days?: number;
  weather?: WeatherPlace;
  /** A reminder at the end of the working day to review it. */
  evening_review?: boolean;
  /** The Monday summary by email, when a mail server is set. */
  weekly_email?: boolean;
}

// ---- weather ------------------------------------------------------------------------------------

export type TempUnit = "celsius" | "fahrenheit";

/** The owner's chosen place; an empty `place` means no weather. */
export interface WeatherPlace {
  place: string;
  latitude: number | null;
  longitude: number | null;
  unit: TempUnit;
}

export type WeatherFeel = "bright" | "mixed" | "gloomy" | "wet" | "stormy" | "wintry";

export interface WeatherPart {
  name: "morning" | "afternoon" | "evening";
  code: number;
  label: string;
  feel: WeatherFeel;
  temp: number;
  rain_chance: number | null;
}

export interface Forecast {
  place: string;
  day: "today" | "tomorrow";
  unit: TempUnit;
  source: "open-meteo" | "demo";
  code: number;
  label: string;
  feel: WeatherFeel;
  high: number;
  low: number;
  rain_chance: number | null;
  sunrise: string | null;
  sunset: string | null;
  current: { temp: number; code: number; label: string; feel: WeatherFeel; is_day: boolean } | null;
  parts: WeatherPart[];
  summary: string;
}

export type WeatherSource = "open-meteo" | "demo" | "off";

export interface WeatherResponse {
  set: boolean;
  available: boolean;
  source: WeatherSource;
  place?: string;
  forecast: Forecast | null;
  error?: string;
}

export interface PlaceMatch {
  name: string;
  region: string;
  country: string;
  latitude: number;
  longitude: number;
  unit: TempUnit;
}

export interface Owner {
  id: string;
  email: string;
  name: string;
  timezone: string;
  prefs: Prefs;
}

export interface Me {
  authenticated: boolean;
  demo_mode: boolean;
  /** The server can sign the owner in with their Google account. */
  google_sign_in?: boolean;
  /** The server can send email. When it cannot, account email goes to the server's log instead. */
  email?: boolean;
  llm: string;
  server_now: string;
  owner?: Owner;
  csrf_token?: string;
}

export interface Item {
  id: string;
  source: Source;
  thread_id: string;
  direction: "in" | "out";
  sender: string;
  sender_name: string;
  contact_tier: Tier;
  received_at: string;
  subject: string;
  preview: string;
  urgency_score: number;
  needs_reply: boolean;
  suggested_action: string;
  status: string;
  important: boolean;
  deadline_at: string | null;
  recipients?: string[];
  body?: string;
  /** "call" for a call to the WhatsApp Business number, with "missed" when nobody answered. */
  labels?: string[];
}

export interface ItemsResponse {
  items: Item[];
  counts: { needs_reply: number; unread: number };
}

export interface ItemDetail {
  item: Item;
  thread: Item[];
  pending_actions: PendingAction[];
}

export interface Attendee {
  email: string;
  name: string;
  response: string;
}

export interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  all_day: boolean;
  location: string;
  organizer: string;
  attendees: Attendee[];
  is_organizer: boolean;
  response_status: string;
  status: string;
  conflict: boolean;
}

export interface CalendarResponse {
  events: CalendarEvent[];
  start: string;
  end: string;
  today: string;
  timezone: string;
}

export interface Priority {
  rank: number;
  title: string;
  kind: string;
  est_minutes: number;
  planned_minutes: number;
  scheduled_minutes: number;
  due_at: string | null;
  scores: { urgency: number; importance: number; effort: number; energy_fit: number; total: number };
  task_id: string | null;
  item_id: string | null;
  /** The first block planned for it today; null when it did not fit on the schedule. */
  plan_item_id: string | null;
  scheduled_start: string | null;
  /** Some of it is planned to finish after a deadline that falls today. */
  late?: boolean;
  why: string;
  /** planned | done | slipped | unscheduled */
  status: string;
}

/** A slot in the day: a meeting from the calendar, or a block Argus planned. */
export interface Block {
  kind: "meeting" | "deep" | "admin" | "comms" | "replies" | string;
  title: string;
  start: string;
  end: string;
  plan_item_id?: string | null;
  priority_rank?: number | null;
  task_id?: string | null;
  item_id?: string | null;
  status?: string;
  event_id?: string;
  location?: string;
  conflict?: boolean;
  /** The deadline of the task this block is for, and whether the block ends after it. */
  due_at?: string | null;
  late?: boolean;
}

export interface ReplyEntry {
  item_id: string;
  source: Source;
  sender: string;
  sender_name: string;
  contact_tier: Tier;
  subject: string;
  preview: string;
  received_at: string;
  urgency_score: number;
  suggested_action: string;
  deadline_at: string | null;
  waiting_minutes: number;
  typical_reply_minutes: number | null;
  overdue: boolean;
  /** "call" (and "missed") when the message is a call to the WhatsApp Business number. */
  labels?: string[];
}

export interface Prep {
  event_id: string;
  title: string;
  start: string;
  end: string;
  attendees: string[];
  notes: { text: string; item_id?: string | null; task_id?: string | null; source?: string }[];
}

export interface Conflict {
  event_ids: string[];
  titles: string[];
  overlap_minutes: number;
  start: string;
  proposed_action_id: string | null;
  suggestion: string;
}

export interface Plan {
  id: string;
  day: string;
  generated_at: string;
  trigger: string;
  priorities: Priority[];
  schedule: Block[];
  reply_queue: ReplyEntry[];
  /** Every message still waiting for a reply; reply_queue holds only the most urgent ten. */
  reply_waiting?: number;
  prep: Prep[];
  conflicts: Conflict[];
  /** The one step Argus suggests starting with. Which id is set depends on the kind. */
  first_action: {
    kind: "resolve_conflict" | "reply" | "start_block" | "none" | (string & {});
    label: string;
    action_id?: string | null;
    item_id?: string | null;
    plan_item_id?: string | null;
  } | null;
  deferred: { title: string; task_id: string | null; reason: string }[];
  stats: {
    meeting_minutes: number;
    free_minutes: number;
    scheduled_minutes: number;
    buffer_minutes: number;
    buffer_pct: number;
    focus_window: [string, string] | null;
  };
  /** Keys of the confirmed learned facts that shaped this plan. */
  used_facts: string[];
  spoken_summary: string;
  review: ReviewResult | null;
}

export interface PlanResponse {
  plan: Plan | null;
  now: string;
  timezone: string;
}

export type SlipReason = "underestimated" | "interrupted" | "meetings" | "low_energy" | "blocked" | "deprioritized" | "other";

export interface ReviewEntry {
  plan_item_id: string;
  title: string;
  kind: string;
  priority_rank: number | null;
  start: string;
  end: string;
  status: string;
  slip_reason: SlipReason | null;
  est_minutes: number;
  actual_minutes: number | null;
}

/** What Argus proposes once the owner has said why things slipped. */
export interface ReviewResult {
  submitted_at: string;
  slip_counts: Record<string, number>;
  adjustments: string[];
}

export interface Review {
  day: string;
  done: ReviewEntry[];
  slipped: ReviewEntry[];
  reasons: SlipReason[];
  adherence: number | null;
  submitted: ReviewResult | null;
  /** The two strongest suggestions from the last two weeks, if any. */
  improvements?: Improvement[];
}

/** Something to try, worked out from the daily figures, with the numbers that led to it. */
export interface Improvement {
  key: string;
  area: "meetings" | "focus" | "replies" | "planning" | "balance";
  title: string;
  advice: string;
  evidence: string;
  link: { href: string; label: string } | null;
  days: number;
  /** Set when the owner put it aside; it comes back on this day. */
  dismissed_until?: string;
}

export interface ImprovementsResponse {
  days_observed: number;
  needed_days: number;
  window_days: number;
  improvements: Improvement[];
  dismissed: number;
}

export interface WeeklyEmail {
  subject: string;
  body: string;
  to: string;
  enabled: boolean;
  mail_configured: boolean;
  demo: boolean;
}

export interface ActionPreview {
  channel: string;
  title: string;
  to?: string | string[];
  subject?: string;
  body?: string;
  start?: string;
  end?: string;
  [key: string]: unknown;
}

export interface PendingAction {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  preview: ActionPreview;
  status: "pending" | "confirmed" | "executed" | "cancelled" | "failed" | string;
  channel: string;
  created_by: string;
  derived_from_external: boolean;
  needs_extra_ack: boolean;
  reason: string;
  created_at: string;
  decided_at: string | null;
  executed_at: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
}

export interface ActionsResponse {
  actions: PendingAction[];
  confirmed_channels: string[];
}

export interface Fact {
  id: string;
  key: string;
  statement: string;
  params: Record<string, unknown>;
  confidence: number;
  evidence_count: number;
  evidence: string[];
  status: "suggested" | "confirmed" | "rejected";
  updated_at: string;
  decided_at: string | null;
}

export interface MetricDay {
  day: string;
  plan_adherence: number | null;
  priorities_completed: number | null;
  reply_latency_minutes: number | null;
  deep_work_minutes: number | null;
  meeting_minutes: number | null;
}

export interface Metrics {
  days: number;
  trend: MetricDay[];
  summary: {
    plan_adherence: number | null;
    priorities_completed: number | null;
    reply_latency_minutes: number | null;
    deep_work_minutes: number | null;
    days_observed: number;
  };
}

export interface Connection {
  id: string;
  provider: string;
  status: string;
  account_label: string;
  scopes: { scope: string; label: string }[];
  last_sync_at: string | null;
  last_error: string | null;
  created_at: string;
  revoked_at: string | null;
  purge_deadline: string | null;
  purged_at: string | null;
  demo: boolean;
  /** Permissions this account does not have yet (Google only). */
  upgrades: { key: string; scope: string; label: string }[];
}

export interface Provider {
  provider: "google" | "imap" | "whatsapp" | "twilio_sms";
  name: string;
  description: string;
  configured: boolean;
  /** Whether more than one account of this kind can be connected. */
  multiple: boolean;
  /** The default account: the first one connected. */
  connection: Connection | null;
  /** Every connected account, the default first. */
  connections: Connection[];
  last_revoked: Connection | null;
  upgrades: { key: string; scope: string; label: string }[];
}

export interface ConnectionsResponse {
  providers: Provider[];
  demo_mode: boolean;
  webhooks: { whatsapp: string; twilio_sms: string };
}

export interface Task {
  id: string;
  title: string;
  kind: "deep" | "admin" | "comms";
  est_minutes: number;
  importance: number;
  due_at: string | null;
  status: "open" | "done" | "dropped";
  source_item_id: string | null;
  actual_minutes: number | null;
  completed_at: string | null;
  created_at: string;
}

/** Something the owner asked Argus to note. */
export interface Note {
  id: string;
  text: string;
  created_at: string;
}

export interface AuditRow {
  id: string | number;
  ts: string;
  actor: string;
  kind: string;
  name: string;
  detail: Record<string, unknown> | string | null;
  action_id: string | null;
}

/** How Argus reaches the owner by email (SMTP_URL on the server). Never the user name or password. */
export interface MailStatus {
  configured: boolean;
  server: string;
  from: string;
}

export interface SessionRow {
  id: string;
  user_agent: string;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  current: boolean;
}

export interface Notification {
  id: string;
  ts: string;
  kind: string;
  title: string;
  body: string;
  speak: boolean;
  read: boolean;
}

export interface VoiceConfig {
  /** The engine in use right now. */
  tts: "browser" | "elevenlabs" | "openai";
  stt: "browser" | "deepgram" | "openai";
  /** True when the server's configuration fixes the engine, so the owner's choice is not used. */
  tts_pinned: boolean;
  available_tts: string[];
}

export interface Contact {
  id: string;
  address: string;
  display: string;
  tier: Tier;
}

export interface TtsResponse {
  provider: string;
  mime?: string;
  audio_b64?: string;
  alignment?: { chars: string[]; starts: number[]; ends: number[] } | null;
}

// ---- conversation ---------------------------------------------------------------------------

export type Cards =
  | { type: "items"; items: Item[]; total?: number }
  | { type: "events"; events: CalendarEvent[] }
  | { type: "brief"; plan: Plan }
  | { type: "draft"; item_id: string; channel: string; to: string; subject: string; draft: string; status: string }
  | { type: "facts"; facts: Fact[] }
  | { type: "note"; id: string; text: string }
  | { type: "action"; action: PendingAction }
  | { type: "weather"; forecast: Forecast };

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  ok?: boolean;
  summary?: string;
  cards?: Cards | null;
  running?: boolean;
}

export type StreamEvent =
  | { type: "start"; conversation_id: string; message_id: string; provider: string }
  | { type: "emotion"; value: Emotion }
  | { type: "tool_start"; id: string; name: string; args: Record<string, unknown> }
  | { type: "tool_result"; id: string; name: string; args: Record<string, unknown>; ok: boolean; summary: string; cards: Cards | null }
  | { type: "text"; delta: string }
  | { type: "done"; message_id: string; conversation_id: string; text: string; emotion?: Emotion; error?: string | null };

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  emotion: Emotion;
  timeline: ToolCall[] | null;
  created_at: string;
}
