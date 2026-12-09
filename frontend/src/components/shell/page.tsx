import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface PageProps {
  title: string;
  description?: ReactNode;
  /** Buttons that act on the whole page, shown beside the title. */
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** The page fills the height it is given and scrolls inside (the inbox, the calendar). */
  fill?: boolean;
}

/**
 * The frame every screen but Today sits in. On small screens the top bar already carries the
 * page title, so the heading here is only rendered on wide ones. Small screens also have the
 * round Jarvis button floating over the bottom corner: a page that scrolls ends with room for it,
 * and a page that fills its height (`fill`) leaves that room inside its own scrolling parts.
 */
export function Page({ title, description, actions, children, className, fill }: PageProps) {
  return (
    <div className={cn("@container mx-auto flex w-full max-w-[76rem] flex-col gap-4 p-4 lg:px-6 lg:py-5", fill ? "h-full min-h-0" : "max-lg:pb-24", className)}>
      <header className="flex shrink-0 flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h1 className="hidden text-[1.375rem] font-semibold leading-tight tracking-tight lg:block">{title}</h1>
          {description ? <p className="text-sm text-fg-2 lg:mt-0.5">{description}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </header>
      {children}
    </div>
  );
}

/** A labelled group of sections inside a page. */
export function Section({ id, title, aside, children, className }: { id: string; title: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-labelledby={id} className={className}>
      <header className="mb-2 flex min-h-7 items-center justify-between gap-3">
        <h2 id={id} className="label">
          {title}
        </h2>
        {aside}
      </header>
      {children}
    </section>
  );
}
