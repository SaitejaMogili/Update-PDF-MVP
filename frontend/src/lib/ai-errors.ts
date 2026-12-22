import OpenAI from "openai";

/**
 * Map OpenAI SDK errors to a safe status + message. The provider's own message
 * (which can echo parts of the prompt) is never shown or logged.
 * The SDK already retries 408/409/429/5xx and connection errors twice with backoff,
 * inside the same job — so retries never charge the user again.
 */
export function aiProviderError(err: unknown): { status: number; message: string; code: string } | null {
  if (err instanceof OpenAI.APIConnectionTimeoutError) {
    return { status: 504, message: "The AI service took too long. Please try again. You have not been charged.", code: "ai_timeout" };
  }
  if (err instanceof OpenAI.RateLimitError) {
    return { status: 429, message: "The AI service is busy right now. Please try again in a minute. You have not been charged.", code: "ai_rate_limited" };
  }
  if (err instanceof OpenAI.APIConnectionError || (err instanceof OpenAI.APIError && (err.status ?? 0) >= 500)) {
    return { status: 503, message: "The AI service is temporarily unavailable. Please try again. You have not been charged.", code: "ai_unavailable" };
  }
  if (err instanceof OpenAI.AuthenticationError || err instanceof OpenAI.PermissionDeniedError) {
    return { status: 503, message: "The AI service is temporarily unavailable. Please try again later. You have not been charged.", code: "ai_not_configured" };
  }
  return null;
}
