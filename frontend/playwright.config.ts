import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

// End-to-end tests run the real stack in demo mode: the API with a made-up workspace and the
// offline, rule-based stand-in for the language model, and the production build of this app.
// Nothing outside this machine is contacted, and no key of any kind is needed.

const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 3210);
const API_PORT = Number(process.env.E2E_API_PORT ?? 8210);
const base = `http://127.0.0.1:${WEB_PORT}`;

// Set once in the process that starts the servers; the test workers inherit them.
process.env.JARVIS_E2E_DB ??= path.join(os.tmpdir(), `jarvis-e2e-${Date.now()}.db`);
process.env.JARVIS_E2E_KEY ??= randomBytes(32).toString("base64");

export default defineConfig({
  testDir: "e2e",
  // One owner and one workspace: every test resets it, so they run one after another.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: base,
    trace: process.env.CI ? "retain-on-failure" : "off",
    screenshot: "only-on-failure",
    // A software renderer, so the living portrait also runs on machines without a GPU.
    launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] },
  },
  projects: [
    { name: "desktop", testIgnore: /phone\.spec\.ts/, use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "phone", testMatch: /phone\.spec\.ts/, use: { ...devices["Pixel 7"] } },
  ],
  webServer: [
    {
      command: `${process.env.PYTHON ?? "python"} -m uvicorn app.main:app --host 127.0.0.1 --port ${API_PORT} --log-level warning`,
      cwd: "../backend",
      url: `http://127.0.0.1:${API_PORT}/health`,
      env: {
        ENV: "dev",
        DEMO_MODE: "true",
        DEMO_CLOCK: "08:45",
        LLM_PROVIDER: "scripted",
        DATABASE_URL: `sqlite:///${process.env.JARVIS_E2E_DB}`,
        MASTER_KEY: process.env.JARVIS_E2E_KEY,
        FRONTEND_URL: base,
        BASE_URL: `${base}/api`,
        RATE_LIMIT_PER_MINUTE: "100000",
        // The run must not depend on the machine it runs on. No .env is read, and whatever the shell
        // exports (an OpenAI key is a common one) is blanked, so no provider and no service is reached
        // and the made-up owner is always the same.
        JARVIS_NO_ENV_FILE: "1",
        OWNER_EMAIL: "owner@example.com",
        OWNER_NAME: "Owner",
        OWNER_TIMEZONE: "Asia/Manila",
        ANTHROPIC_API_KEY: "",
        ELEVENLABS_API_KEY: "",
        OPENAI_API_KEY: "",
        DEEPGRAM_API_KEY: "",
        TTS_PROVIDER: "auto",
        STT_PROVIDER: "auto",
        GOOGLE_CLIENT_ID: "",
        GOOGLE_CLIENT_SECRET: "",
        REDIS_URL: "",
        SMTP_URL: "",
        TRUST_PROXY: "false",
        OTEL_EXPORTER_OTLP_ENDPOINT: "",
        WEATHER_PROVIDER: "demo",
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `npm run build && npm run start -- -H 127.0.0.1 -p ${WEB_PORT}`,
      url: `${base}/login`,
      env: { API_URL: `http://127.0.0.1:${API_PORT}`, NEXT_PUBLIC_API_WS_URL: "", NEXT_OUTPUT: "", NEXT_TELEMETRY_DISABLED: "1" },
      reuseExistingServer: false,
      timeout: 300_000,
    },
  ],
});
