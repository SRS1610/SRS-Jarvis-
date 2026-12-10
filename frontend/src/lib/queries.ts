"use client";

// Server state: one hook per API resource, with the invalidations each change needs.

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api, setCsrfToken } from "./api";
import { useArgus } from "./jarvis";
import type {
  MailStatus,
  ActionsResponse, AuditRow, ImprovementsResponse, WeeklyEmail, CalendarResponse, ChatMessage, ConnectionsResponse, Contact, Fact, ItemDetail, ItemsResponse, Me, Metrics,
  Note, Notification, Owner, PendingAction, PlaceMatch, PlanResponse, Prefs, Priority, Review, ReviewResult, SessionRow, SlipReason, Task, Tier,
  VoiceConfig, WeatherResponse, WeatherSource,
} from "./types";

export const keys = {
  me: ["me"] as const,
  items: (filter: string, q: string, source: string) => ["items", filter, q, source] as const,
  item: (id: string) => ["item", id] as const,
  calendar: (start: string, end: string) => ["calendar", start, end] as const,
  plan: ["plan"] as const,
  review: ["review"] as const,
  actions: (status: string) => ["actions", status] as const,
  facts: ["facts"] as const,
  metrics: (days: number) => ["metrics", days] as const,
  connections: ["connections"] as const,
  tasks: (status: string) => ["tasks", status] as const,
  notes: ["notes"] as const,
  notifications: ["notifications"] as const,
  audit: (limit: number) => ["audit", limit] as const,
  sessions: ["sessions"] as const,
  voice: ["voice-config"] as const,
  messages: ["messages"] as const,
  focus: ["focus"] as const,
  contacts: ["contacts"] as const,
  weather: ["weather"] as const,
  places: (q: string) => ["weather-places", q] as const,
  mail: ["settings-mail"] as const,
  improvements: (all: boolean) => ["improvements", all] as const,
  weekly: ["weekly-email"] as const,
};

/** Everything a confirmed action, a sync or a new plan can change. */
export function refreshWorkspace(qc: QueryClient): void {
  for (const key of ["items", "item", "calendar", "plan", "review", "actions", "tasks", "notes", "notifications", "audit", "connections", "weather"]) {
    void qc.invalidateQueries({ queryKey: [key] });
  }
}

export function useMe() {
  return useQuery({
    queryKey: keys.me,
    queryFn: async () => {
      const me = await api<Me>("/auth/me");
      setCsrfToken(me.csrf_token);
      // The app shows the server's clock (demo mode runs on a fixed one), so learn it first.
      useArgus.getState().setClock(me.server_now);
      return me;
    },
    staleTime: 60_000,
  });
}

export function useItems(filter: string, q = "", source = "") {
  return useQuery({
    queryKey: keys.items(filter, q, source),
    queryFn: () => api<ItemsResponse>(`/items?${new URLSearchParams({ filter, ...(q ? { q } : {}), ...(source ? { source } : {}) })}`),
    placeholderData: (previous) => previous, // keep the list on screen while a filter or search loads
  });
}

export function useItem(id: string | null) {
  return useQuery({ queryKey: keys.item(id ?? ""), queryFn: () => api<ItemDetail>(`/items/${id}`), enabled: Boolean(id) });
}

export function useCalendar(start: string, end: string) {
  return useQuery({
    queryKey: keys.calendar(start, end),
    queryFn: () => api<CalendarResponse>(`/calendar?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`),
  });
}

let lastPlan = "";

function planQuery(qc: QueryClient) {
  return {
    queryKey: keys.plan,
    queryFn: async () => {
      const res = await api<PlanResponse>("/plan/today");
      // A freshly built plan can come with new proposals (a fix for a calendar conflict).
      const stamp = res.plan ? `${res.plan.id}:${res.plan.generated_at}` : "";
      if (stamp && stamp !== lastPlan) {
        lastPlan = stamp;
        void qc.invalidateQueries({ queryKey: ["actions"] });
      }
      return res;
    },
  };
}

export function usePlan() {
  return useQuery(planQuery(useQueryClient()));
}

export function useReview() {
  return useQuery({ queryKey: keys.review, queryFn: () => api<{ review: Review | null }>("/plan/review") });
}

export function useActions(status: "pending" | "all" = "pending") {
  // The first request for the day's plan builds it, and building it can add a proposal (a fix for a
  // calendar clash). The list is asked for once the plan has answered, so it is complete the first
  // time it is shown instead of growing a moment later.
  // This only watches the plan: it loads it if nothing has yet, and never asks for it again itself.
  const planned =
    useQuery({ ...planQuery(useQueryClient()), notifyOnChangeProps: ["status"], refetchOnMount: false, refetchOnWindowFocus: false, refetchOnReconnect: false })
      .status !== "pending";
  return useQuery({ queryKey: keys.actions(status), queryFn: () => api<ActionsResponse>(`/actions?status=${status}`), refetchInterval: 60_000, enabled: planned });
}

export function useFacts() {
  return useQuery({ queryKey: keys.facts, queryFn: () => api<{ facts: Fact[]; note: string }>("/insights/facts") });
}

export function useMetrics(days = 14) {
  // Changing the range keeps the last charts on screen until the new numbers arrive.
  return useQuery({ queryKey: keys.metrics(days), queryFn: () => api<Metrics>(`/insights/metrics?days=${days}`), placeholderData: (previous) => previous });
}

/** What to try, from the last two weeks of daily figures. With `all`, the ones put aside too. */
export function useImprovements(all = false) {
  return useQuery({ queryKey: keys.improvements(all), queryFn: () => api<ImprovementsResponse>(`/insights/improvements${all ? "?all=true" : ""}`) });
}

/** Put a suggestion aside for 30 days, or bring it back. */
export function useSetAside() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ key, restore }: { key: string; restore?: boolean }) =>
      api<{ key: string; dismissed_until: string | null }>(`/insights/improvements/${encodeURIComponent(key)}/${restore ? "restore" : "dismiss"}`, { method: "POST" }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["improvements"] });
      void qc.invalidateQueries({ queryKey: keys.review });
      void qc.invalidateQueries({ queryKey: keys.weekly });
    },
  });
}

/** The Monday email as it would go out now. */
export function useWeeklyEmail(enabled = true) {
  return useQuery({ queryKey: keys.weekly, queryFn: () => api<WeeklyEmail>("/insights/weekly-email"), enabled });
}

export function useConnections() {
  return useQuery({ queryKey: keys.connections, queryFn: () => api<ConnectionsResponse>("/connections") });
}

export function useTasks(status: "open" | "done" | "all" = "open") {
  return useQuery({ queryKey: keys.tasks(status), queryFn: () => api<{ tasks: Task[] }>(`/tasks?status=${status}`) });
}

/** What the owner asked Argus to note, newest first. */
export function useNotes() {
  return useQuery({ queryKey: keys.notes, queryFn: () => api<{ notes: Note[] }>("/notes") });
}

/** Notices Argus has raised and the owner has not dealt with yet (brief ready, patterns found, a check-in). */
export function useNotifications(enabled = true) {
  return useQuery({
    queryKey: keys.notifications,
    queryFn: () => api<{ notifications: Notification[] }>("/notifications?unread=true"),
    refetchInterval: 60_000,
    enabled,
  });
}

export function useDismissNotice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<unknown>(`/notifications/${id}/read`, { method: "POST" }),
    onSettled: () => void qc.invalidateQueries({ queryKey: keys.notifications }),
  });
}

export function useLogEnergy() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (level: number) => api<unknown>("/activity/energy", { body: { level } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.notifications }),
  });
}

export function useContacts() {
  return useQuery({ queryKey: keys.contacts, queryFn: () => api<{ contacts: Contact[] }>("/contacts") });
}

/** Say how much someone matters. Their messages are re-ranked, so the inbox and the plan follow. */
export function useSetContact() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { address: string; display: string; tier: Tier }) => api<{ contact: Contact }>("/contacts", { method: "PUT", body: v }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.contacts });
      refreshWorkspace(qc);
    },
  });
}

export function useAudit(limit = 100) {
  return useQuery({
    queryKey: keys.audit(limit),
    queryFn: () => api<{ chain_ok: boolean; rows: AuditRow[] }>(`/audit?limit=${limit}`),
    placeholderData: (previous) => previous, // asking for older records keeps the ones on screen
  });
}

export function useSessions() {
  return useQuery({ queryKey: keys.sessions, queryFn: () => api<{ sessions: SessionRow[] }>("/auth/sessions") });
}

export function useVoiceConfig(enabled = true) {
  return useQuery({ queryKey: keys.voice, queryFn: () => api<VoiceConfig>("/voice/config"), staleTime: 5 * 60_000, enabled });
}

/** Whether Argus can email the owner, and through which server. */
export function useMailStatus() {
  return useQuery({ queryKey: keys.mail, queryFn: async () => (await api<{ mail: MailStatus }>("/settings")).mail });
}

/** The day's weather at the owner's place. The server keeps each forecast for half an hour. */
export function useWeather() {
  return useQuery({ queryKey: keys.weather, queryFn: () => api<WeatherResponse>("/weather"), staleTime: 10 * 60_000, refetchInterval: 30 * 60_000 });
}

/** Places matching what the owner typed in Settings. */
export function usePlaces(q: string) {
  return useQuery({
    queryKey: keys.places(q),
    queryFn: () => api<{ places: PlaceMatch[]; source: WeatherSource; error?: string }>(`/weather/places?q=${encodeURIComponent(q)}`),
    enabled: q.length >= 2,
    staleTime: 10 * 60_000,
    placeholderData: (previous) => previous,
  });
}

export function useMessages(enabled = true) {
  return useQuery({
    queryKey: keys.messages,
    queryFn: () => api<{ conversation_id: string | null; messages: ChatMessage[] }>("/chat/messages"),
    staleTime: Infinity,
    enabled,
  });
}

export function useFocus() {
  return useQuery({ queryKey: keys.focus, queryFn: () => api<{ active: boolean; started_at: string | null; now: string }>("/activity/focus") });
}

// ---- changes ------------------------------------------------------------------------------------

export interface SettingsPatch {
  name?: string;
  timezone?: string;
  prefs?: Partial<Omit<Prefs, "voice">> & { voice?: Partial<Prefs["voice"]> };
}

export function useSaveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ["settings"],
    // The change shows at once; the request then confirms it.
    onMutate: (patch: SettingsPatch) => {
      qc.setQueryData<Me>(keys.me, (me) => {
        if (!me?.owner) return me;
        const { voice, ...rest } = patch.prefs ?? {};
        const prefs: Prefs = { ...me.owner.prefs, ...rest, voice: { ...me.owner.prefs.voice, ...voice } };
        return { ...me, owner: { ...me.owner, name: patch.name ?? me.owner.name, timezone: patch.timezone ?? me.owner.timezone, prefs } };
      });
    },
    mutationFn: (patch: SettingsPatch) => {
      // The API replaces the voice block as a whole, so send it complete (onMutate has merged it).
      const voice = patch.prefs?.voice ? qc.getQueryData<Me>(keys.me)?.owner?.prefs.voice : undefined;
      const prefs = patch.prefs ? { ...patch.prefs, ...(voice ? { voice } : {}) } : undefined;
      return api<{ owner: Owner }>("/settings", { method: "PATCH", body: { ...patch, prefs } });
    },
    onSuccess: ({ owner }, patch) => {
      // With several changes in flight, only the last answer is the whole truth.
      if (qc.isMutating({ mutationKey: ["settings"] }) <= 1) qc.setQueryData<Me>(keys.me, (me) => (me ? { ...me, owner } : me));
      void qc.invalidateQueries({ queryKey: keys.plan });
      // The speech engine follows the owner's choice.
      if (patch.prefs?.voice?.provider) void qc.invalidateQueries({ queryKey: keys.voice });
      if (patch.prefs?.retention_days) refreshWorkspace(qc);
      if (patch.prefs?.weather) void qc.invalidateQueries({ queryKey: keys.weather });
    },
    // Not saved: show what the server really has.
    onError: () => void qc.invalidateQueries({ queryKey: keys.me }),
  });
}

export function useConfirmAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; first_use_ack?: boolean; external_ack?: boolean }) =>
      api<{ action: PendingAction }>(`/actions/${v.id}/confirm`, { body: { first_use_ack: Boolean(v.first_use_ack), external_ack: Boolean(v.external_ack) } }),
    onSettled: () => {
      refreshWorkspace(qc);
      void qc.invalidateQueries({ queryKey: keys.me });
    },
  });
}

export function useEditAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; payload: Record<string, unknown> }) =>
      api<{ action: PendingAction }>(`/actions/${v.id}`, { method: "PATCH", body: { payload: v.payload } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["actions"] }),
  });
}

export function useCancelAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<{ action: PendingAction }>(`/actions/${id}/cancel`, { method: "POST" }),
    onSettled: () => refreshWorkspace(qc),
  });
}

export function useTriage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; action: string }) => api<unknown>(`/items/${v.id}/triage`, { body: { action: v.action } }),
    onSuccess: () => refreshWorkspace(qc),
  });
}

/** What the owner sets on a task. The planner ranks by the due time and importance, and plans by kind and length. */
export interface TaskFields {
  title: string;
  kind: Task["kind"];
  est_minutes: number;
  importance: number;
  due_at: string | null;
}

export function useAddTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: TaskFields) => api<{ task: Task }>("/tasks", { body: v }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["tasks"] }),
  });
}

export function useEditTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, due_at, ...rest }: Partial<TaskFields> & { id: string }) =>
      api<{ task: Task }>(`/tasks/${id}`, { method: "PATCH", body: { ...rest, ...(due_at === null ? { clear_due: true } : due_at ? { due_at } : {}) } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["tasks"] }),
  });
}

/** Finish a task or take that back. Today's blocks for it follow, so the plan and the review are refreshed too. */
export function useSetTaskStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; status: "open" | "done" }) => api<{ task: Task }>(`/tasks/${v.id}`, { method: "PATCH", body: { status: v.status } }),
    onSuccess: () => refreshWorkspace(qc),
  });
}

export function useDeleteTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<unknown>(`/tasks/${id}`, { method: "DELETE" }),
    onSuccess: () => refreshWorkspace(qc),
  });
}

export function useNoteToTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<{ task: Task }>(`/notes/${id}/task`, { method: "POST" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.notes });
      void qc.invalidateQueries({ queryKey: ["tasks"] });
    },
  });
}

export function useDeleteNote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<unknown>(`/notes/${id}`, { method: "DELETE" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.notes }),
  });
}

export function useGeneratePlan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (from_time?: string) => api<PlanResponse>("/plan/generate", { body: from_time ? { from_time } : {} }),
    onSuccess: () => refreshWorkspace(qc),
  });
}

export function useCompletePlanItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; actual_minutes?: number }) =>
      api<unknown>(`/plan/items/${v.id}/complete`, { body: v.actual_minutes ? { actual_minutes: v.actual_minutes } : {} }),
    onSuccess: () => refreshWorkspace(qc),
  });
}

/**
 * Tick a priority off. One that is on the schedule closes its block; one that did not fit today
 * has no block, so its task is finished directly.
 */
export function useTickPriority() {
  const block = useCompletePlanItem();
  const task = useSetTaskStatus();
  return {
    pending: block.isPending || task.isPending,
    can: (p: Priority) => Boolean(p.plan_item_id || p.task_id),
    tick: (p: Priority) => {
      if (p.plan_item_id) block.mutate({ id: p.plan_item_id });
      else if (p.task_id) task.mutate({ id: p.task_id, status: "done" });
    },
  };
}

export function useSubmitReview() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (slips: Record<string, SlipReason>) => api<{ review: Review; result: ReviewResult }>("/plan/review", { body: { slips } }),
    onSuccess: () => {
      refreshWorkspace(qc);
      void qc.invalidateQueries({ queryKey: ["metrics"] });
    },
  });
}

export function useDecideFact() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; status?: Fact["status"]; statement?: string; params?: Record<string, unknown> }) =>
      api<{ fact: Fact }>(`/insights/facts/${v.id}`, { method: "PATCH", body: { status: v.status, statement: v.statement, params: v.params } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.facts });
      void qc.invalidateQueries({ queryKey: keys.plan });
      void qc.invalidateQueries({ queryKey: ["improvements"] }); // a confirmed pattern can settle a suggestion
    },
  });
}

export function useDeleteFact() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<unknown>(`/insights/facts/${id}`, { method: "DELETE" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.facts }),
  });
}

export function useSimple<V = void>(run: (v: V) => Promise<unknown>, invalidate: readonly (readonly unknown[])[] = []) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: () => {
      if (invalidate.length) for (const key of invalidate) void qc.invalidateQueries({ queryKey: key as unknown[] });
      else refreshWorkspace(qc);
    },
  });
}
