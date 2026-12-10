"use client";

import { useRef, useState, type TouchEvent } from "react";
import { Conversation } from "@/components/jarvis/conversation";
import { NowPanel } from "@/components/jarvis/now-panel";
import { TabPanel, Tabs, type TabItem } from "@/components/ui/tabs";
import { useJarvis } from "@/lib/jarvis";
import { useActions, useNotifications } from "@/lib/queries";
import { ownsSidewaysTouch, swipeDirection } from "@/lib/swipe";
import { cn } from "@/lib/utils";

type Tab = "now" | "conversation";
const ORDER: Tab[] = ["now", "conversation"];

/** Now (what needs attention) and Conversation (the transcript), as tabs. On a touch screen a sideways swipe changes the tab too. */
export function DrawerTabs({ idBase, className }: { idBase: string; className?: string }) {
  const tab = useJarvis((s) => s.drawerTab);
  const setTab = useJarvis((s) => s.setDrawerTab);
  const pending = useActions("pending").data?.actions.length ?? 0;
  const notices = useNotifications().data?.notifications.length ?? 0;
  const tabs: TabItem<Tab>[] = [
    { id: "now", label: "Now", count: pending + notices },
    { id: "conversation", label: "Conversation" },
  ];

  // Which side the panel came in from after a swipe, so it follows the finger. A tap on a tab clears it.
  const [from, setFrom] = useState<"left" | "right" | null>(null);
  const touch = useRef<{ x: number; y: number; at: number } | null>(null);
  const onTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    const t = e.touches[0];
    touch.current = t && e.touches.length === 1 && !ownsSidewaysTouch(e.target as Element, e.currentTarget) ? { x: t.clientX, y: t.clientY, at: e.timeStamp } : null;
  };
  const onTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    const start = touch.current;
    const t = e.changedTouches[0];
    touch.current = null;
    if (!start || !t) return;
    const step = swipeDirection(t.clientX - start.x, t.clientY - start.y, e.timeStamp - start.at);
    const next = step ? ORDER[ORDER.indexOf(tab) + step] : undefined;
    if (!next) return;
    setFrom(step > 0 ? "right" : "left");
    setTab(next);
  };
  const slide = from === "right" ? "slide-from-right" : from === "left" ? "slide-from-left" : undefined;

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", className)}>
      <Tabs
        label="Jarvis panel"
        idBase={idBase}
        tabs={tabs}
        value={tab}
        onChange={(id) => {
          setFrom(null);
          setTab(id);
        }}
        stretch
        className="shrink-0 px-2"
      />
      <div
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        onTouchCancel={() => {
          touch.current = null;
        }}
      >
        <TabPanel idBase={idBase} id="now" active={tab === "now"} className={cn("relative min-h-0 flex-1 overflow-y-auto", slide)}>
          <NowPanel />
        </TabPanel>
        <TabPanel idBase={idBase} id="conversation" active={tab === "conversation"} className={cn("flex min-h-0 flex-1 flex-col", slide)}>
          <Conversation />
        </TabPanel>
      </div>
    </div>
  );
}
