// Leaving the workspace. Always a full page load: it drops every answer, message and token
// the app was holding in memory, which a client-side route change would keep.

import { api } from "./api";

export function leave(path = "/login"): void {
  window.location.assign(path);
}

export async function signOut(): Promise<void> {
  try {
    await api("/auth/logout", { method: "POST" });
  } finally {
    leave();
  }
}
