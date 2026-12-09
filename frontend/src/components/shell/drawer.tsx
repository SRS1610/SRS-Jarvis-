"use client";

import { Conversation } from "@/components/jarvis/conversation";
import { NowPanel } from "@/components/jarvis/now-panel";
import { TabPanel, Tabs, type TabItem } from "@/components/ui/tabs";
import { useJarvis } from "@/lib/jarvis";
import { useActions, useNotifications } from "@/lib/queries";
import { cn } from "@/lib/utils";

type Tab = "now" | "conversation";

/** Now (what needs attention) and Conversation (the transcript), as tabs. */
export function DrawerTabs({ idBase, className }: { idBase: string; className?: string }) {
  const tab = useJarvis((s) => s.drawerTab);
  const setTab = useJarvis((s) => s.setDrawerTab);
  const pending = useActions("pending").data?.actions.length ?? 0;
  const notices = useNotifications().data?.notifications.length ?? 0;
  const tabs: TabItem<Tab>[] = [
    { id: "now", label: "Now", count: pending + notices },
    { id: "conversation", label: "Conversation" },
  ];
  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", className)}>
      <Tabs label="Jarvis panel" idBase={idBase} tabs={tabs} value={tab} onChange={setTab} stretch className="shrink-0 px-2" />
      <TabPanel idBase={idBase} id="now" active={tab === "now"} className="min-h-0 flex-1 overflow-y-auto">
        <NowPanel />
      </TabPanel>
      <TabPanel idBase={idBase} id="conversation" active={tab === "conversation"} className="flex min-h-0 flex-1 flex-col">
        <Conversation />
      </TabPanel>
    </div>
  );
}
