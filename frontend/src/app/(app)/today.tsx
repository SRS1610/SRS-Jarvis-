"use client";

import { Stage } from "@/components/jarvis/stage";
import { useIsDesktop } from "@/components/shell/context";
import { DrawerTabs } from "@/components/shell/drawer";

/** Today: Jarvis on stage. On a wide screen the drawer sits beside it; on a phone, below. */
export function Today() {
  const desktop = useIsDesktop();
  if (desktop)
    return (
      <>
        {/* The phone layout has the screen's name in its top bar; here the stage fills the page. */}
        <h1 className="sr-only">Today</h1>
        <Stage className="flex-1" />
      </>
    );
  return (
    <>
      <h2 className="sr-only">Jarvis</h2>
      <Stage frame="bust" bleed className="h-[45dvh] shrink-0" />
      <DrawerTabs idBase="today" />
    </>
  );
}
