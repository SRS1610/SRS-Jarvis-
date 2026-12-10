"use client";

import { useSession } from "@/components/shell/context";
import { Page } from "@/components/shell/page";
import { SaveProvider, SaveStatus } from "@/components/settings/controls";
import { AuditLog, Data, DemoTools, Devices, Keyboard } from "./data";
import { CheckInTimes, Priorities, Profile, Schedule } from "@/components/settings/general";
import { Look, Voice } from "@/components/settings/voice-look";
import { Email } from "@/components/settings/email";
import { Face } from "@/components/settings/face";
import { Reviews } from "@/components/settings/reviews";
import { Install } from "@/components/settings/install";
import { Weather } from "@/components/settings/weather";

const SECTIONS = [
  { id: "profile", label: "You" },
  { id: "schedule", label: "Working day" },
  { id: "priorities", label: "Who matters" },
  { id: "weather", label: "Weather" },
  { id: "voice", label: "Voice" },
  { id: "look", label: "Look" },
  { id: "face", label: "Argus's face" },
  { id: "checkins", label: "Check-ins" },
  { id: "reviews", label: "Reviews" },
  { id: "email", label: "Email" },
  { id: "data", label: "Privacy and data" },
  { id: "install", label: "On your phone" },
  { id: "devices", label: "Devices" },
  { id: "audit", label: "Audit log" },
  { id: "keyboard", label: "Keyboard" },
];

export function Settings() {
  const { demo } = useSession();
  const sections = demo ? [...SECTIONS, { id: "demo", label: "Demo" }] : SECTIONS;
  return (
    <SaveProvider>
      <Page title="Settings" description="How Argus works for you." actions={<SaveStatus />}>
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 @3xl:grid-cols-[10.5rem_minmax(0,1fr)]">
          <nav aria-label="Settings sections" className="min-w-0 @3xl:sticky @3xl:top-5">
            <ul className="flex gap-1 overflow-x-auto pb-1 [scrollbar-width:none] @3xl:flex-col @3xl:overflow-visible @3xl:pb-0">
              {sections.map((s) => (
                <li key={s.id} className="shrink-0">
                  <a
                    href={`#${s.id}`}
                    className="flex h-8 items-center whitespace-nowrap rounded-md border border-line px-3 text-[0.8125rem] text-fg-2 transition-colors hover:border-line-strong hover:text-fg @3xl:border-transparent @3xl:hover:border-transparent @3xl:hover:bg-accent-soft"
                  >
                    {s.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          {/* Each section is a target for the links above and from other pages (Connections links to #data). */}
          <div className="flex min-w-0 flex-col gap-4 [&>section]:scroll-mt-4">
            <Profile />
            <Schedule />
            <Priorities />
            <Weather />
            <Voice />
            <Look />
            <Face />
            <CheckInTimes />
            <Reviews />
            <Email />
            <Data />
            <Install />
            <Devices />
            <AuditLog />
            <Keyboard />
            {demo ? <DemoTools /> : null}
          </div>
        </div>
      </Page>
    </SaveProvider>
  );
}
