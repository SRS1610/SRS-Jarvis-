"use client";

// The command bar ( / ): go anywhere, run a quick request, or just ask.

import * as D from "@radix-ui/react-dialog";
import { CornerDownLeft, MessageSquare, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useMemo, useState, type KeyboardEvent } from "react";
import { useFocusReturn } from "@/components/ui/dialog";
import { useJarvis } from "@/lib/jarvis";
import { useGeneratePlan, useSaveSettings } from "@/lib/queries";
import { signOut } from "@/lib/session";
import { cn } from "@/lib/utils";
import { useSession } from "./context";
import { CHIPS } from "./dock";
import { NAV } from "./nav";

interface Command {
  id: string;
  label: string;
  group: string;
  run: () => void;
}

export function CommandBar() {
  const open = useJarvis((s) => s.commandOpen);
  const setOpen = useJarvis((s) => s.setCommandOpen);
  const focusReturn = useFocusReturn();
  return (
    <D.Root open={open} onOpenChange={setOpen}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/65 backdrop-blur-[2px]" />
        <D.Content aria-describedby={undefined} {...focusReturn} className="fixed left-1/2 top-[14vh] z-50 w-[min(92vw,36rem)] -translate-x-1/2 overflow-hidden rounded-xl border border-line-strong bg-panel text-fg shadow-2xl animate-in">
          <D.Title className="sr-only">Command bar</D.Title>
          {open ? <Palette close={() => setOpen(false)} /> : null}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

function Palette({ close }: { close: () => void }) {
  const id = useId();
  const router = useRouter();
  const { owner } = useSession();
  const save = useSaveSettings();
  const generate = useGeneratePlan();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const muted = useJarvis((s) => s.muted);

  const commands = useMemo<Command[]>(() => {
    const s = useJarvis.getState();
    const ask = (text: string) => () => void s.send(text, "text");
    return [
      ...CHIPS.map((c) => ({ id: `ask-${c}`, label: c, group: "Ask Jarvis", run: ask(c) })),
      { id: "ask-calendar", label: "What is on my calendar today?", group: "Ask Jarvis", run: ask("What is on my calendar today?") },
      ...NAV.map((n) => ({ id: `go-${n.href}`, label: `Go to ${n.label}`, group: "Go to", run: () => router.push(n.href) })),
      { id: "replan", label: "Re-plan my day from now", group: "Do", run: () => generate.mutate(undefined, { onSuccess: () => s.toast("The plan has been rebuilt from now.", "ok") }) },
      {
        id: "mute",
        label: muted ? "Turn the voice on" : "Turn the voice off (text only)",
        group: "Do",
        run: () => {
          s.setMuted(!muted);
          save.mutate({ prefs: { voice: { muted: !muted } } });
        },
      },
      { id: "theme", label: owner.prefs.theme === "light" ? "Switch to the dark theme" : "Switch to the light theme", group: "Do", run: () => save.mutate({ prefs: { theme: owner.prefs.theme === "light" ? "dark" : "light" } }) },
      { id: "stop", label: "Stop speaking", group: "Do", run: () => s.stop() },
      {
        id: "signout",
        label: "Sign out",
        group: "Do",
        run: () => void signOut(),
      },
    ];
  }, [generate, muted, owner.prefs.theme, router, save]);

  const q = query.trim().toLowerCase();
  const matches = q ? commands.filter((c) => c.label.toLowerCase().includes(q)) : commands;
  // Anything typed can always be sent to Jarvis as it is.
  const options: Command[] = q ? [...matches, { id: "free", label: `Ask Jarvis: “${query.trim()}”`, group: "Ask Jarvis", run: () => void useJarvis.getState().send(query.trim(), "text") }] : matches;
  const active = Math.min(cursor, options.length - 1);

  const choose = (c: Command | undefined) => {
    if (!c) return;
    close();
    c.run();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursor((active + 1) % options.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor((active - 1 + options.length) % options.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(options[active]);
    }
  };

  return (
    <>
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search size={18} className="shrink-0 text-fg-3" aria-hidden />
        <input
          autoFocus
          role="combobox"
          aria-label="Type a command or a question"
          aria-expanded
          aria-controls={`${id}-list`}
          aria-activedescendant={options[active] ? `${id}-${active}` : undefined}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(0);
          }}
          onKeyDown={onKey}
          placeholder="Type a command or a question"
          autoComplete="off"
          className="h-14 min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-fg-3"
        />
      </div>
      <ul id={`${id}-list`} role="listbox" aria-label="Commands" className="relative max-h-[50vh] overflow-y-auto p-2">
        {options.map((c, i) => {
          const first = i === 0 || options[i - 1]?.group !== c.group;
          return (
            <li key={c.id} role="presentation">
              {first ? <p className="label px-3 pb-1 pt-2">{c.group}</p> : null}
              <div
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === active}
                onPointerMove={() => setCursor(i)}
                onClick={() => choose(c)}
                className={cn("flex h-10 cursor-pointer items-center gap-3 rounded-md px-3 text-sm", i === active ? "bg-accent-soft text-fg" : "text-fg-2")}
              >
                {c.group === "Ask Jarvis" ? <MessageSquare size={15} className="shrink-0 text-fg-3" aria-hidden /> : <span className="w-[15px]" />}
                <span className="min-w-0 flex-1 truncate">{c.label}</span>
                {i === active ? <CornerDownLeft size={14} className="text-fg-3" aria-hidden /> : null}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
