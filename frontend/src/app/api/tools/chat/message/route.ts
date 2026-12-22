import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { chargedStream } from "@/lib/jobs/charged-stream";
import { embedQuery, searchChunks } from "@/lib/tools/chat";
import { openai } from "@/lib/openai";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Sets the job expiry (maxDuration + grace). The stream can't outlive this.
export const maxDuration = 300;

const CREDIT_COST = 5;

const bodySchema = z.object({
  sessionId: z.string().uuid(),
  message: z.string().min(1).max(2000),
});

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return new Response(JSON.stringify({ error: "Invalid request — check the message and session." }), { status: 400 });
  }

  const { sessionId, message } = parsed.data;
  const service = createServiceClient();

  // Verify session belongs to user
  const { data: session } = await service
    .from("chat_sessions")
    .select("id, file_ids, expires_at")
    .eq("id", sessionId)
    .eq("user_id", user.id)
    .single();

  if (!session) {
    return new Response(JSON.stringify({ error: "Session not found" }), { status: 404 });
  }
  // Retention (BUG-047): an expired conversation is closed, not charged; it is deleted by the cleanup job.
  if (session.expires_at && Date.parse(session.expires_at as string) <= Date.now()) {
    return new Response(JSON.stringify({ error: "This chat has expired and is being deleted for your privacy. Upload the PDF again to start a new chat." }), { status: 410 });
  }

  const fileId = session.file_ids[0] as string;

  // Charge (job + credits, atomic) → stream → charged only once the answer is saved.
  return chargedStream({
    service,
    userId: user.id,
    tool: "chat",
    cost: CREDIT_COST,
    inputFileIds: (session.file_ids ?? []) as string[],
    params: { sessionId },
    maxDurationSeconds: maxDuration,
    requestSignal: request.signal,
    errorData: JSON.stringify({ error: "Stream failed" }),
    failureMessage: "Stream failed",
    run: async ({ send, signal }) => {
      // Get chat history (last 10 messages)
      const { data: history } = await service
        .from("chat_messages")
        .select("role, content")
        .eq("session_id", sessionId)
        .order("created_at", { ascending: false })
        .limit(10);

      const historyMessages = (history ?? []).reverse().map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      }));

      // Embed query + vector search
      let contextText = "";
      try {
        const embedding = await embedQuery(message);
        const chunks = await searchChunks(embedding, fileId, 5);
        contextText = chunks
          .map((c) => `[Page ${c.pageNumber}] ${c.content}`)
          .join("\n\n");
      } catch {
        // Non-fatal: continue without context if search fails
      }

      const systemPrompt = contextText
        ? `You are a helpful assistant that answers questions about the user's PDF document.
Use ONLY the following document excerpts to answer. If the answer isn't in the excerpts, say so.
Cite page numbers when relevant (e.g. "According to page 3...").

Document excerpts:
${contextText}`
        : "You are a helpful assistant that answers questions about the user's PDF document.";

      // Save user message
      const { error: userSaveError } = await service.from("chat_messages").insert({
        session_id: sessionId,
        role: "user",
        content: message,
      });
      if (userSaveError) throw new Error("save_user_message_failed");

      const stream = await openai.chat.completions.create(
        {
          model: "gpt-4o-mini",
          stream: true,
          messages: [
            { role: "system", content: systemPrompt },
            ...historyMessages,
            { role: "user", content: message },
          ],
        },
        { signal },
      );

      let fullResponse = "";
      for await (const chunk of stream) {
        const token = chunk.choices[0]?.delta?.content ?? "";
        if (token) {
          fullResponse += token;
          send(JSON.stringify({ text: token }));
        }
      }

      // Save assistant message + update session timestamp. Delivered = saved.
      const [saved] = await Promise.all([
        service.from("chat_messages").insert({
          session_id: sessionId,
          role: "assistant",
          content: fullResponse,
        }),
        service
          .from("chat_sessions")
          .update({ last_message_at: new Date().toISOString() })
          .eq("id", sessionId),
      ]);
      if (saved.error) throw new Error("save_answer_failed");

      send(JSON.stringify({ done: true }));
    },
  });
}
