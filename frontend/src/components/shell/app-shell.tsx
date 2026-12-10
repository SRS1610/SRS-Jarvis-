"use client";

import { Menu, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AvatarHost, AvatarSlot } from "@/components/avatar/avatar-host";
import { Captions, MiniStage } from "@/components/jarvis/stage";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/field";
import { ErrorNote } from "@/components/ui/panel";
import { STATUS_LABEL, useArgus } from "@/lib/jarvis";
import { useActions, useMe, usePlan } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { useBoot } from "./boot";
import { CommandBar } from "./command-bar";
import { SessionContext, useIsDesktop, type Session } from "./context";
import { Dock, useVoiceToggles } from "./dock";
import { DrawerTabs } from "./drawer";
import { isActive, NAV, pageTitle } from "./nav";
import { Mark, Rail, ThemeToggle } from "./rail";
import { Shortcuts } from "./shortcuts";

/** Shown while the session is being checked. */
export function Splash({ error, retry }: { error?: unknown; retry?: () => void }) {
  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-5 px-6">
      <Mark size={56} />
      {error ? (
        <div className="max-w-md">
          <ErrorNote error={error} retry={retry} />
        </div>
      ) : (
        <p role="status" className="label">
          Starting Argus…
        </p>
      )}
    </div>
  );
}

// ---- small screens ------------------------------------------------------------------------------

function MobileBar({ title }: { title: string }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const voice = useVoiceToggles();
  return (
    <header className="flex min-h-12 shrink-0 items-center gap-3 border-b border-line bg-bg-2 px-3 pt-[env(safe-area-inset-top)]">
      <Link href="/" aria-label="Argus, today" className="rounded-full">
        <Mark size={28} />
      </Link>
      <h1 className="min-w-0 flex-1 truncate text-base font-semibold">{title}</h1>
      <ThemeToggle />
      <button type="button" onClick={() => setOpen(true)} aria-label="Open the menu" aria-haspopup="dialog" className="inline-flex h-10 w-10 items-center justify-center rounded-md text-fg-2 hover:bg-accent-soft hover:text-fg">
        <Menu size={20} aria-hidden />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="Menu" sheet>
          <nav aria-label="Main">
            <ul className="grid grid-cols-2 gap-2">
              {NAV.map(({ href, label, icon: Icon }) => {
                const active = isActive(pathname, href);
                return (
                  <li key={href}>
                    <Link
                      href={href}
                      onClick={() => setOpen(false)}
                      aria-current={active ? "page" : undefined}
                      className={cn("flex h-12 items-center gap-3 rounded-lg border px-3 text-sm font-medium", active ? "border-line-strong bg-accent-soft text-accent" : "border-line text-fg-2")}
                    >
                      <Icon size={18} aria-hidden />
                      {label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          {/* The dock has no room for these on a phone. */}
          <div className="mt-4 flex flex-col gap-3 border-t border-line pt-4">
            <Switch checked={!voice.muted} onChange={(on) => voice.setMuted(!on)} label="Spoken replies" hint="Off means text only. Captions are shown either way." />
            <Switch
              checked={voice.handsFree}
              onChange={voice.setHandsFree}
              disabled={!voice.can}
              label="Hands-free"
              hint={voice.can ? "The microphone reopens after each reply." : "Voice input is not available in this browser."}
            />
          </div>
        </DialogContent>
      </Dialog>
    </header>
  );
}

/** On small screens, away from Today: a round Argus button that opens the bottom sheet. */
function FloatingArgus() {
  const open = useArgus((s) => s.sheetOpen);
  const setOpen = useArgus((s) => s.setSheetOpen);
  const avatar = useArgus((s) => s.avatar);
  const pending = useActions("pending").data?.actions.length ?? 0;
  return (
    <>
      <div className="pointer-events-none absolute inset-x-3 bottom-3 flex items-end justify-end gap-3">
        <Captions size="sm" className="pointer-events-auto min-w-0 flex-1 items-end" />
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          aria-label={`Open Argus. ${STATUS_LABEL[avatar]}${pending ? `, ${pending} waiting for your OK` : ""}`}
          className="pointer-events-auto relative h-16 w-16 shrink-0 rounded-full border-2 border-line-strong shadow-glow"
        >
          <span className="absolute inset-0 overflow-hidden rounded-full">
            <AvatarSlot frame="face" className="h-full w-full" />
          </span>
          {pending ? <span className="absolute -right-1 -top-1 min-w-5 rounded-full bg-accent px-1 text-center font-mono text-[0.6875rem] leading-5 text-accent-ink">{pending}</span> : null}
        </button>
      </div>
      {open ? (
        <div role="dialog" aria-modal="true" aria-label="Argus" className="fixed inset-0 z-40 flex flex-col justify-end">
          <button type="button" aria-label="Close Argus" onClick={() => setOpen(false)} className="absolute inset-0 bg-black/65" />
          <div className="relative flex max-h-[92dvh] min-h-[70dvh] flex-col overflow-hidden rounded-t-2xl border border-b-0 border-line bg-bg-2 animate-in">
            <MiniStage
              priority={2}
              className="h-[clamp(11rem,30dvh,15rem)]"
              aside={
                <button type="button" onClick={() => setOpen(false)} aria-label="Close Argus" className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-line bg-bg/85 text-fg hover:border-line-strong">
                  <X size={16} aria-hidden />
                </button>
              }
            />
            <DrawerTabs idBase="sheet" />
            <Dock />
          </div>
        </div>
      ) : null}
    </>
  );
}

// ---- shell --------------------------------------------------------------------------------------

export function AppShell({ children }: { children: ReactNode }) {
  const me = useMe();
  useBoot(me.data);
  // Warm the data every screen leans on while the session is being checked.
  usePlan();
  useActions("pending");
  const router = useRouter();
  const pathname = usePathname();
  const desktop = useIsDesktop();
  const owner = me.data?.owner;
  const signedOut = me.data ? !me.data.authenticated : false;
  const needsSetup = owner ? !owner.prefs.onboarded : false;

  useEffect(() => {
    if (signedOut) router.replace("/login");
    else if (needsSetup) router.replace("/onboarding");
  }, [signedOut, needsSetup, router]);

  const session = useMemo<Session | null>(() => (owner && me.data ? { owner, demo: me.data.demo_mode, llm: me.data.llm } : null), [owner, me.data]);
  if (!session || needsSetup) return <Splash error={me.error} retry={() => void me.refetch()} />;

  const today = pathname === "/";
  return (
    <SessionContext.Provider value={session}>
      {desktop ? (
        <div className="grid h-dvh grid-cols-[auto_minmax(0,1fr)_24rem] 2xl:grid-cols-[auto_minmax(0,1fr)_27rem]">
          <Rail />
          <div className="flex min-h-0 min-w-0 flex-col">
            <main id="main" tabIndex={-1} className={cn("relative min-h-0 flex-1", today ? "flex flex-col p-4 pb-3" : "overflow-y-auto")}>
              {children}
            </main>
            <Dock />
          </div>
          <aside aria-label="Argus: what needs you, and the conversation" className="flex min-h-0 flex-col border-l border-line bg-bg-2">
            {today ? null : <MiniStage className="h-52 border-b border-line" />}
            <DrawerTabs idBase="drawer" />
          </aside>
        </div>
      ) : (
        <div className="flex h-dvh flex-col">
          <MobileBar title={pageTitle(pathname)} />
          <div className="relative flex min-h-0 flex-1 flex-col">
            <main id="main" tabIndex={-1} className={cn("relative min-h-0 flex-1", today ? "flex flex-col" : "overflow-y-auto")}>
              {children}
            </main>
            {today ? null : <FloatingArgus />}
          </div>
          {/* Away from Today the page needs the height: the quick requests stay one tap away, in the sheet. */}
          <Dock chips={today} />
        </div>
      )}
      <AvatarHost style={owner?.prefs.avatar_style ?? "hologram"} />
      <Shortcuts />
      <CommandBar />
    </SessionContext.Provider>
  );
}
