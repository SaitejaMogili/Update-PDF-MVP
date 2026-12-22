import "server-only";
import OpenAI from "openai";

// Lazy init — build succeeds without env vars present at compile time
let _openai: OpenAI | null = null;

export const openai: OpenAI = new Proxy({} as OpenAI, {
  get(_target, prop: string | symbol) {
    if (!_openai) {
      // 240 s per request: below the routes' 300 s maxDuration, so a hung call fails
      // (and is refunded) instead of the function being killed. SDK default retries: 2.
      _openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY!, timeout: 240_000, maxRetries: 2 });
    }
    return _openai[prop as keyof OpenAI];
  },
});
