import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { get, post } from "./api";

/** Phase 9 API (Super Admin): reminder rules and the notification log. */

export interface ReminderRuleRow { label: string; minShelfHrs: number; maxShelfHrs: number | null; offsetsHrs: number[]; schedule?: string }
export interface RuleVersion { version: number; publishedAt: string; publishedBy: string | null; rules: ReminderRuleRow[] }
export interface RulesResponse { current: number; versions: RuleVersion[] }

export type Channel = "IN_APP" | "PUSH" | "EMAIL";
export type NotifyStatus = "QUEUED" | "SENT" | "DELIVERED" | "FAILED" | "OPENED" | "SUPPRESSED";
export interface LogRow {
  id: string; groupId: string; kind: string; channel: Channel; status: NotifyStatus; provider: string | null; providerMsgId: string | null;
  title: string; error: string | null; attempts: number; customer: string;
  createdAt: string; sentAt: string | null; deliveredAt: string | null; openedAt: string | null;
}
export interface Tally { channel: Channel; status: NotifyStatus; count: number }
export interface NotificationLog {
  providers: { push: string; mail: string; sms: string; workers: boolean };
  reminders: { pending: number; dueIn24h: number; overdue: number };
  last24h: Tally[]; last7d: Tally[]; items: LogRow[];
}

const qs = (o: Record<string, string | number | undefined>) =>
  new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)])).toString();

export const useReminderRules = () => useQuery({ queryKey: ["admin", "reminder-rules"], queryFn: () => get<RulesResponse>("/admin/reminder-rules") });

export function usePublishRules() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (rules: ReminderRuleRow[]) => post<{ version: number }>("/admin/reminder-rules", { rules }),
    onSuccess: () => Promise.all([qc.invalidateQueries({ queryKey: ["admin", "reminder-rules"] }), qc.invalidateQueries({ queryKey: ["admin", "notifications"] })]),
  });
}

export const useNotificationLog = (channel?: Channel | "", status?: NotifyStatus | "") =>
  useQuery({
    queryKey: ["admin", "notifications", channel, status],
    queryFn: () => get<NotificationLog>(`/admin/notifications?${qs({ channel: channel || undefined, status: status || undefined, limit: 200 })}`),
    refetchInterval: 30_000,
  });

/** "72 h" → "3 days"; hours under a day stay hours. */
export function hoursLabel(h: number): string {
  if (h === 0) return "on the day";
  if (h % 24 === 0) return `${h / 24} ${h === 24 ? "day" : "days"}`;
  return `${h} h`;
}

/** Shelf-life band, as the SRS writes it. */
export function bandLabel(min: number, max: number | null): string {
  const d = (h: number) => (h % 24 === 0 ? `${h / 24} d` : `${h} h`);
  return max === null ? `${d(min)} and over` : `${d(min)} to under ${d(max)}`;
}
