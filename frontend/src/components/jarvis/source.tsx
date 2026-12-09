import { CalendarDays, Mail, MessageCircle, MessageSquareText } from "lucide-react";
import { CHANNEL_LABEL } from "@/lib/format";
import { cn } from "@/lib/utils";

const ICONS = { gmail: Mail, email: Mail, whatsapp: MessageCircle, sms: MessageSquareText, calendar: CalendarDays } as const;

/** Where something came from or will go: email, WhatsApp, SMS or the calendar. */
export function SourceIcon({ source, size = 16, className }: { source: string; size?: number; className?: string }) {
  const Icon = ICONS[source as keyof typeof ICONS] ?? Mail;
  return <Icon size={size} aria-label={CHANNEL_LABEL[source] ?? source} role="img" className={cn("shrink-0 text-fg-3", className)} />;
}
