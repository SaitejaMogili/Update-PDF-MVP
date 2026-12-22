import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { chargedStream } from "@/lib/jobs/charged-stream";
import { embedQuery, searchBrain } from "@/lib/brain";
import { openai } from "@/lib/openai";

export const dynamic = "force-dynamic";

const CREDIT_COST = 5;

export const runtime = "nodejs";
// Sets the job expiry (maxDuration + grace). The stream can't outlive this.
export const maxDuration = 300;

const bodySchema = z.object({
  message: z.string().min(1).max(2000),
  sessionId: z.string().uuid().optional(),
  agentName: z.string().max(50).optional(),
});

const AGENT_PROMPTS: Record<string, string> = {
  Legal:
    "You are a legal analyst reviewing contracts and legal documents. Identify key clauses, obligations, risks, and important dates. Always cite sources as [filename, p.N].",
  HR: "You analyze HR documents including policies, employment contracts, and handbooks. Highlight key policies, rights, obligations, and compliance requirements. Always cite sources as [filename, p.N].",
  Finance:
    "You review financial documents including reports, invoices, contracts, and statements. Extract key figures, trends, and financial obligations. Always cite sources as [filename, p.N].",
  General:
    "You answer questions about the documents in this workspace. Be thorough, accurate, and concise. Always cite sources as [filename, p.N].",
};

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
  }

  const { id: workspaceId } = await params;
  const body = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return new Response(JSON.stringify({ error: "Invalid request — check the message." }), { status: 400 });
  }

  const { message, sessionId: incomingSessionId, agentName = "General" } = parsed.data;
  const service = createServiceClient();

  // Verify workspace ownership and get file_ids
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: workspace } = await (service.from("brain_workspaces" as never) as any)
    .select("id,file_ids")
    .eq("id", workspaceId)
    .eq("user_id", user.id)
    .single();

  if (!workspace) {
    return new Response(JSON.stringify({ error: "Workspace not found" }), { status: 404 });
  }

  const fileIds: string[] = workspace.file_ids ?? [];
  if (fileIds.length === 0) {
    return new Response(
      JSON.stringify({ error: "Add documents to your workspace first" }),
      { status: 400 }
    );
  }

  // Set in prepare(), used by run().
  let resolvedSessionId = "";
  let historyMessages: Array<{ role: "user" | "assistant"; content: string }> = [];
  let systemPromptBase = AGENT_PROMPTS[agentName] ?? AGENT_PROMPTS.General;

  // Charge (job + credits, atomic) → stream → charged only once the answer is saved.
  return chargedStream({
    service,
    userId: user.id,
    tool: "brain-chat",
    cost: CREDIT_COST,
    inputFileIds: fileIds,
    params: { workspaceId, agentName },
    maxDurationSeconds: maxDuration,
    requestSignal: request.signal,
    errorData: JSON.stringify({ error: "Stream failed" }),
    failureMessage: "Stream failed",

    prepare: async () => {
      // Resolve session
      let sessionId = incomingSessionId ?? null;
      if (sessionId) {
        // Verify ownership of existing session
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data: existingSession } = await (service.from("brain_sessions" as never) as any)
          .select("id")
          .eq("id", sessionId)
          .eq("user_id", user.id)
          .single();
        if (!existingSession) sessionId = null; // Treat as new session if invalid
      }
      if (!sessionId) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data: newSession } = await (service.from("brain_sessions" as never) as any)
          .insert({ workspace_id: workspaceId, user_id: user.id, agent_name: agentName })
          .select("id")
          .single();
        sessionId = newSession?.id ?? null;
      }
      if (!sessionId) {
        // Job is failed and refunded by chargedStream.
        return new Response(JSON.stringify({ error: "Failed to create session" }), { status: 500 });
      }
      resolvedSessionId = sessionId;

      // Save user message
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (service.from("brain_messages" as never) as any).insert({
        session_id: resolvedSessionId,
        role: "user",
        content: message,
        citations: [],
      });

      // Fetch recent message history (last 10)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: history } = await (service.from("brain_messages" as never) as any)
        .select("role,content")
        .eq("session_id", resolvedSessionId)
        .order("created_at", { ascending: false })
        .limit(10);

      historyMessages = ((history ?? []) as Array<{ role: string; content: string }>)
        .reverse()
        .slice(0, -1) // exclude the message we just inserted
        .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

      // Fetch agent system prompt
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data: agentRow } = await (service.from("brain_agents" as never) as any)
          .select("system_prompt")
          .eq("name", agentName)
          .single();
        if (agentRow?.system_prompt) {
          systemPromptBase = agentRow.system_prompt + " Always cite sources as [filename, p.N].";
        }
      } catch {
        // Use fallback
      }
      return null;
    },

    run: async ({ send, signal }) => {
      let fullResponse = "";
      const citations: Array<{ filename: string; pageNumber: number }> = [];

      // Embed query and search
      const embedding = await embedQuery(message);
      const chunks = await searchBrain(embedding, fileIds, 8);

      // Build context with citations
      const contextText = chunks
        .map((c) => `[Source: ${c.filename}, p.${c.pageNumber}] ${c.content}`)
        .join("\n\n");

      // Extract unique citations
      const seen = new Set<string>();
      for (const c of chunks) {
        const key = `${c.filename}:${c.pageNumber}`;
        if (!seen.has(key)) {
          seen.add(key);
          citations.push({ filename: c.filename, pageNumber: c.pageNumber });
        }
      }

      const systemPrompt = contextText
        ? `${systemPromptBase}\n\nDocument context:\n${contextText}`
        : systemPromptBase;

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

      for await (const chunk of stream) {
        const token = chunk.choices[0]?.delta?.content ?? "";
        if (token) {
          fullResponse += token;
          send(JSON.stringify({ token }));
        }
      }

      // Save assistant message first: delivered = saved (then meta + [DONE], as before).
      const [saved] = await Promise.all([
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (service.from("brain_messages" as never) as any).insert({
          session_id: resolvedSessionId,
          role: "assistant",
          content: fullResponse,
          citations,
        }),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (service.from("brain_sessions" as never) as any)
          .update({ last_message_at: new Date().toISOString() })
          .eq("id", resolvedSessionId),
      ]);
      if (saved?.error) throw new Error("save_answer_failed");

      // Send meta (sessionId + citations) before DONE
      send(JSON.stringify({ meta: { sessionId: resolvedSessionId, citations } }));
      send("[DONE]");
    },
  });
}
