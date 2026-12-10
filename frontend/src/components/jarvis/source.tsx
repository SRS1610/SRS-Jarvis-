import { CalendarDays, Mail, MessageCircle, MessageSquareText, PhoneIncoming, PhoneMissed } from "lucide-react";
import { CHANNEL_LABEL } from "@/lib/format";
import { cn } from "@/lib/utils";

const ICONS = { gmail: Mail, email: Mail, whatsapp: MessageCircle, sms: MessageSquareText, calendar: CalendarDays } as const;

/** What a call item is called aloud and on screen, or null when the item is a message. */
export function callLabel(source: string, labels?: string[]): string | null {
  if (!labels?.includes("call")) return null;
  const channel = CHANNEL_LABEL[source] ?? source;
  return labels.includes("missed") ? `Missed ${channel} call` : `${channel} call`;
}

/** Where something came from or will go: email, WhatsApp, SMS or the calendar; a phone for a call. */
export function SourceIcon({ source, labels, size = 16, className }: { source: string; labels?: string[]; size?: number; className?: string }) {
  const call = callLabel(source, labels);
  const missed = Boolean(call && labels?.includes("missed"));
  const Icon = missed ? PhoneMissed : call ? PhoneIncoming : (ICONS[source as keyof typeof ICONS] ?? Mail);
  return (
    <Icon
      size={size}
      aria-label={call ?? CHANNEL_LABEL[source] ?? source}
      role="img"
      className={cn("shrink-0", missed ? "text-danger" : "text-fg-3", className)}
    />
  );
}
