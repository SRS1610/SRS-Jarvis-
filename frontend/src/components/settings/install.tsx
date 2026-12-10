"use client";

// Putting Argus on a phone's home screen. It then opens full screen, like an app, and keeps nothing
// of the owner's on the phone: everything still comes from the Argus server each time.

import { Check, Download, Share, SquarePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { useArgus } from "@/lib/jarvis";
import { useInstall } from "@/lib/install";

export function Install() {
  const { state, install } = useInstall();
  const toast = useArgus((s) => s.toast);
  return (
    <Panel id="install" title="Argus on your phone">
      {state === "installed" ? (
        <p className="flex items-center gap-2 text-sm text-fg">
          <Check size={16} className="text-ok" aria-hidden />
          Argus is installed on this device and opens from its own icon.
        </p>
      ) : state === "offer" ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 basis-64 text-[0.8125rem] text-fg-2">Add Argus to this device. It opens from its own icon, full screen, without the browser around it.</p>
          <Button
            variant="primary"
            onClick={() => void install().then((ok) => ok && toast("Argus is installed. Open it from its icon.", "ok"))}
          >
            <Download size={16} aria-hidden />
            Install Argus
          </Button>
        </div>
      ) : state === "ios" ? (
        <ol className="flex flex-col gap-2 text-[0.8125rem] text-fg-2">
          <li className="flex items-center gap-2">
            <span className="tabular text-fg-3">1.</span> In Safari, tap Share <Share size={15} aria-label="(the square with an arrow)" className="text-fg" />
          </li>
          <li className="flex items-center gap-2">
            <span className="tabular text-fg-3">2.</span> Choose Add to Home Screen <SquarePlus size={15} aria-hidden className="text-fg" />, then Add.
          </li>
          <li className="flex items-center gap-2">
            <span className="tabular text-fg-3">3.</span> Open Argus from its new icon and sign in once.
          </li>
        </ol>
      ) : state === "insecure" ? (
        <p className="text-[0.8125rem] text-fg-2">
          This page is not served over HTTPS, so browsers will not install it. Open Argus at its HTTPS address to install it on a phone.
        </p>
      ) : (
        <p className="text-[0.8125rem] text-fg-2">
          Open Argus on your phone and add it to the home screen: in Chrome on Android, open the menu (⋮) and choose Install app or Add to Home screen; on an iPhone, in Safari, tap Share, then Add to Home Screen.
        </p>
      )}
      <p className="mt-3 text-xs text-fg-3">
        The phone keeps no messages, plans or settings: each time, it asks your Argus server, and it needs to reach that server over HTTPS. Signing out on the phone, or from Devices below, ends its access.
      </p>
    </Panel>
  );
}
