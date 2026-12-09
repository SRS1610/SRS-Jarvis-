"use client";

// Server state: one hook per API resource, with the invalidations each change needs.

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { api, setCsrfToken } from "./api";
import { useJarvis } from "./jarvis";
import type {
  ActionsResponse, AuditRow, CalendarResponse, ChatMessage, ConnectionsResponse, Fact, ItemDetail, ItemsResponse, Me, Metrics,
  Notification, Owner, PendingAction, PlanResponse, Prefs, Review, ReviewResult, SessionRow, SlipReason, Task, VoiceConfig,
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
  notifications: ["notifications"] as const,
  audit: (limit: number) => ["audit", limit] as const,
  sessions: ["sessions"] as const,
  voice: ["voice-config"] as const,
  messages: ["messages"] as const,
  focus: ["focus"] as const,
};

/** Everything a confirmed action, a sync or a new plan can change. */
export function refreshWorkspace(qc: QueryClient): void {
  for (const key of ["items", "item", "calendar", "plan", "review", "actions", "tasks", "notifications", "audit", "connections"]) {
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
      useJarvis.getState().setClock(me.server_now);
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

export function usePlan() {
  const qc = useQueryClient();
  return useQuery({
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
  });
}

export function useReview() {
  return useQuery({ queryKey: keys.review, queryFn: () => api<{ review: Review | null }>("/plan/review") });
}

export function useActions(status: "pending" | "all" = "pending") {
  return useQuery({ queryKey: keys.actions(status), queryFn: () => api<ActionsResponse>(`/actions?status=${status}`), refetchInterval: 60_000 });
}

export function useFacts() {
  return useQuery({ queryKey: keys.facts, queryFn: () => api<{ facts: Fact[]; note: string }>("/insights/facts") });
}

export function useMetrics(days = 14) {
  // Changing the range keeps the last charts on screen until the new numbers arrive.
  return useQuery({ queryKey: keys.metrics(days), queryFn: () => api<Metrics>(`/insights/metrics?days=${days}`), placeholderData: (previous) => previous });
}

export function useConnections() {
  return useQuery({ queryKey: keys.connections, queryFn: () => api<ConnectionsResponse>("/connections") });
}

export function useTasks(status: "open" | "done" | "all" = "open") {
  return useQuery({ queryKey: keys.tasks(status), queryFn: () => api<{ tasks: Task[] }>(`/tasks?status=${status}`) });
}

export function useNotifications() {
  return useQuery({ queryKey: keys.notifications, queryFn: () => api<{ notifications: Notification[] }>("/notifications"), refetchInterval: 60_000 });
}

export function useAudit(limit = 100) {
  return useQuery({ queryKey: keys.audit(limit), queryFn: () => api<{ chain_ok: boolean; rows: AuditRow[] }>(`/audit?limit=${limit}`) });
}

export function useSessions() {
  return useQuery({ queryKey: keys.sessions, queryFn: () => api<{ sessions: SessionRow[] }>("/auth/sessions") });
}

export function useVoiceConfig(enabled = true) {
  return useQuery({ queryKey: keys.voice, queryFn: () => api<VoiceConfig>("/voice/config"), staleTime: 5 * 60_000, enabled });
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
    mutationFn: (patch: SettingsPatch) => {
      // The API replaces the voice block as a whole, so send it complete.
      const current = qc.getQueryData<Me>(keys.me)?.owner?.prefs.voice;
      const prefs = patch.prefs?.voice && current ? { ...patch.prefs, voice: { ...current, ...patch.prefs.voice } } : patch.prefs;
      return api<{ owner: Owner }>("/settings", { method: "PATCH", body: { ...patch, prefs } });
    },
    onSuccess: ({ owner }) => {
      qc.setQueryData<Me>(keys.me, (me) => (me ? { ...me, owner } : me));
      void qc.invalidateQueries({ queryKey: keys.plan });
    },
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
