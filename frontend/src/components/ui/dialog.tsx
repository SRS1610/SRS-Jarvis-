"use client";

import * as D from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { anchor, restore, type Anchor } from "@/lib/focus";
import { cn } from "@/lib/utils";

export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

interface ContentProps {
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  className?: string;
  /** Slides up from the bottom edge instead of sitting in the centre (the mobile drawer). */
  sheet?: boolean;
  hideTitle?: boolean;
}

/**
 * Radix hands the focus back to its own Trigger only. Most dialogs here are opened from code (a
 * card's Confirm, a calendar entry, the / key), so remember what had the focus and give it back.
 * If that control is gone by then, the nearest card or section that is still there gets it.
 */
export function useFocusReturn() {
  const opener = useRef<Anchor | null>(null);
  return {
    onOpenAutoFocus: () => {
      opener.current = anchor(document.activeElement);
    },
    onCloseAutoFocus: (e: Event) => {
      if (restore(opener.current)) e.preventDefault();
      opener.current = null;
    },
  };
}

export function DialogContent({ title, description, children, className, sheet, hideTitle }: ContentProps) {
  const focusReturn = useFocusReturn();
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[2px]" />
      <D.Content
        // Without a description Radix asks for this to be stated; with one it wires the id itself.
        {...(description ? {} : { "aria-describedby": undefined })}
        {...focusReturn}
        className={cn(
          "fixed z-50 flex flex-col border border-line bg-panel text-fg shadow-2xl animate-in",
          sheet
            ? "inset-x-0 bottom-0 max-h-[88dvh] rounded-t-2xl border-b-0"
            : "left-1/2 top-1/2 max-h-[88dvh] w-[min(92vw,34rem)] -translate-x-1/2 -translate-y-1/2 rounded-xl",
          className,
        )}
      >
        <div className={cn("flex items-start gap-4 px-5 pt-5", hideTitle && "sr-only")}>
          <div className="min-w-0 flex-1">
            <D.Title className="text-lg font-semibold leading-snug">{title}</D.Title>
            {description ? <D.Description className="mt-1 text-sm text-fg-2">{description}</D.Description> : null}
          </div>
        </div>
        <div className="relative min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-4">{children}</div>
        <D.Close
          aria-label="Close"
          className="absolute right-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-md text-fg-2 hover:bg-accent-soft hover:text-fg"
        >
          <X size={18} aria-hidden />
        </D.Close>
      </D.Content>
    </D.Portal>
  );
}

export function DialogFooter({ children }: { children: ReactNode }) {
  return <div className="mt-5 flex flex-wrap justify-end gap-2">{children}</div>;
}
