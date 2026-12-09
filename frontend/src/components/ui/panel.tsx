import { CircleAlert, LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Button } from "./button";

interface PanelProps {
  title?: string;
  /** Shown beside the title: a count, a time, a small control. */
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  /** Lets a link elsewhere on the page jump to this panel. */
  id?: string;
}

/** A framed instrument panel with an uppercase label. As a grid or flex item it may shrink below its content. */
export function Panel({ title, aside, children, className, bodyClassName, id }: PanelProps) {
  return (
    <section id={id} className={cn("hud min-w-0", className)} aria-label={title}>
      {title || aside ? (
        <header className="flex min-h-10 items-center justify-between gap-3 border-b border-line px-4">
          {title ? <h2 className="label">{title}</h2> : <span />}
          {aside}
        </header>
      ) : null}
      <div className={cn("p-4", bodyClassName)}>{children}</div>
    </section>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn("animate-pulse rounded bg-panel-2", className)} />;
}

export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div role="status" className="flex items-center gap-2 py-6 text-sm text-fg-3">
      <LoaderCircle size={16} className="animate-spin" aria-hidden />
      {label}…
    </div>
  );
}

export function ErrorNote({ error, retry }: { error: unknown; retry?: () => void }) {
  const message = error instanceof ApiError ? error.message : "Something went wrong while loading this.";
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-danger/60 bg-danger/5 px-4 py-3 text-sm">
      <CircleAlert size={16} className="text-danger" aria-hidden />
      <span className="min-w-0 flex-1 text-fg">{message}</span>
      {retry ? (
        <Button size="sm" onClick={retry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      {icon ? <div className="text-fg-3">{icon}</div> : null}
      <p className="font-medium text-fg">{title}</p>
      {children ? <div className="max-w-sm text-sm text-fg-2">{children}</div> : null}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line bg-bg-2 px-1.5 py-0.5 font-mono text-[0.6875rem] text-fg-2">{children}</kbd>;
}
