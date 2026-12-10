/** Where the Jarvis API listens, as seen from this app's server. The browser never talks to it directly. */
export const API_ORIGIN = (process.env.API_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
