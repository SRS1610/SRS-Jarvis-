import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit tests cover the parts that are plain logic: lip sync, the avatar's behaviour, the speech
// queue, dates, chart scales and gestures. What needs a browser is tested end to end (e2e/).
export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
