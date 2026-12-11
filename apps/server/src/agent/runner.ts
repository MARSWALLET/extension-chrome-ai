import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { BrowserToolNameSchema, type BrowserToolName } from "@agent/shared";
import type { ServerConfig } from "../config.js";
import { schema, type Database } from "../db/index.js";
import type { WsHub } from "../ws/hub.js";

interface ChatCompletionMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: {
      name: string;
      arguments: string;
    };
  }>;
}

interface DeepSeekResponse {
  choices?: Array<{
    message?: ChatCompletionMessage;
    finish_reason?: string;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
  error?: {
    message?: string;
  };
}

const BROWSER_TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "list_tabs",
      description: "List all open tabs in the user's Chrome browser (id, title, url, active).",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "open_tab",
      description: "Open a new Chrome tab, optionally navigating to a URL.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "URL to open (e.g. https://example.com)" },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "switch_tab",
      description: "Focus and activate an existing tab by its tabId.",
      parameters: {
        type: "object",
        properties: {
          tabId: { type: "integer", description: "Chrome tab ID from list_tabs" },
        },
        required: ["tabId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "close_tab",
      description: "Close an open Chrome tab by its tabId.",
      parameters: {
        type: "object",
        properties: {
          tabId: { type: "integer", description: "Chrome tab ID to close" },
        },
        required: ["tabId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "navigate",
      description: "Navigate the active tab (or specified tabId) to a URL.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "Destination URL" },
          tabId: { type: "integer", description: "Optional tab ID" },
        },
        required: ["url"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_page",
      description:
        "Read the current page title, URL, visible text, and interactive elements (with ref IDs like e1, e2 for clicking/typing).",
      parameters: {
        type: "object",
        properties: {
          tabId: { type: "integer", description: "Optional tab ID (defaults to active tab)" },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "screenshot",
      description: "Capture a PNG screenshot of the currently visible tab.",
      parameters: {
        type: "object",
        properties: {
          tabId: { type: "integer", description: "Optional tab ID" },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "click",
      description: "Click an interactive element on the page using its ref from read_page (e.g. e3).",
      parameters: {
        type: "object",
        properties: {
          ref: { type: "string", description: "Element ref from read_page (e.g. e1)" },
          tabId: { type: "integer", description: "Optional tab ID" },
          doubleClick: { type: "boolean", description: "Whether to double-click" },
        },
        required: ["ref"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "type_text",
      description: "Type text into an input or textarea element using its ref from read_page.",
      parameters: {
        type: "object",
        properties: {
          ref: { type: "string", description: "Element ref from read_page" },
          text: { type: "string", description: "Text to type" },
          clearFirst: { type: "boolean", description: "Clear existing value first (default true)" },
          submit: { type: "boolean", description: "Press Enter / submit form after typing" },
          tabId: { type: "integer", description: "Optional tab ID" },
        },
        required: ["ref", "text"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "press_key",
      description: "Send a keyboard key press (e.g. Enter, Escape, Tab, ArrowDown) to the page.",
      parameters: {
        type: "object",
        properties: {
          key: { type: "string", description: "Key name (e.g. Enter, Escape, Tab)" },
          tabId: { type: "integer", description: "Optional tab ID" },
        },
        required: ["key"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "select_option",
      description: "Select an option in a <select> dropdown element by value or label.",
      parameters: {
        type: "object",
        properties: {
          ref: { type: "string", description: "Element ref from read_page" },
          value: { type: "string", description: "Option value or visible text" },
          tabId: { type: "integer", description: "Optional tab ID" },
        },
        required: ["ref", "value"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "scroll",
      description: "Scroll the page up, down, left, or right.",
      parameters: {
        type: "object",
        properties: {
          direction: { type: "string", enum: ["up", "down", "left", "right"] },
          amount: { type: "integer", description: "Pixels to scroll (default 500)" },
          tabId: { type: "integer", description: "Optional tab ID" },
        },
        required: ["direction"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "wait_for",
      description: "Wait a number of milliseconds (up to 10000) for the page to load or settle.",
      parameters: {
        type: "object",
        properties: {
          ms: { type: "integer", description: "Milliseconds to wait (default 1500)" },
          tabId: { type: "integer", description: "Optional tab ID" },
        },
        additionalProperties: false,
      },
    },
  },
] as const;

function truncateToolOutput(data: unknown, maxChars = 14_000): string {
  const json = JSON.stringify(data);
  if (json.length <= maxChars) return json;
  return `${json.slice(0, maxChars)}... [truncated ${json.length - maxChars} chars]`;
}

export interface RunAgentResult {
  assistantMessage: typeof schema.messages.$inferSelect;
  steps: Array<typeof schema.actionSteps.$inferSelect>;
}

export async function runAgentTurn(params: {
  chatId: string;
  browserId: string | null;
  config: ServerConfig;
  db: Database;
  hub: WsHub;
}): Promise<RunAgentResult> {
  const { chatId, browserId, config, db, hub } = params;

  if (!config.DEEPSEEK_API_KEY) {
    throw new Error("DEEPSEEK_API_KEY is not configured on the server.");
  }

  const historyRows = await db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.chatId, chatId))
    .orderBy(asc(schema.messages.createdAt));

  const browserOnline = Boolean(browserId && hub.isBrowserOnline(browserId));

  let runId: string | null = null;
  if (browserId) {
    const [run] = await db
      .insert(schema.agentRuns)
      .values({
        chatId,
        browserId,
        status: "running",
        maxSteps: config.AGENT_MAX_STEPS,
        currentStep: 0,
      })
      .returning();
    runId = run?.id ?? null;
  }

  if (runId) {
    hub.broadcastToWeb({
      type: "run_status",
      chatId,
      runId,
      status: "running",
      currentStep: 0,
      maxSteps: config.AGENT_MAX_STEPS,
    });
  }

  const systemPrompt = browserOnline
    ? [
        "You are Personal Browser Agent, a helpful AI assistant connected directly to the user's live Chrome browser.",
        "You can inspect tabs, navigate, read pages, click elements, type into forms, scroll, and take screenshots using your tools.",
        "When interacting with a page, call read_page first to discover element ref IDs (like e1, e2) before clicking or typing.",
        "Be concise, accurate, and format your final answers in clean Markdown.",
      ].join("\n")
    : [
        "You are Personal Browser Agent, a helpful AI assistant.",
        "No paired Chrome browser is currently online for this chat, so browser tools are unavailable right now.",
        "Answer the user's question helpfully in clean Markdown, and if they asked to control their browser, let them know to select an online paired browser.",
      ].join("\n");

  const conversation: ChatCompletionMessage[] = [
    { role: "system", content: systemPrompt },
    ...historyRows.slice(-20).map((m) => ({
      role: m.role as "user" | "assistant",
      content: m.content,
    })),
  ];

  const baseUrl = config.DEEPSEEK_BASE_URL.replace(/\/$/, "");
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let stepIndex = 0;
  let finalText = "";
  const createdSteps: Array<typeof schema.actionSteps.$inferSelect> = [];

  try {
    for (let iteration = 0; iteration < config.AGENT_MAX_STEPS; iteration += 1) {
      const response = await fetch(`${baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.DEEPSEEK_API_KEY}`,
        },
        body: JSON.stringify({
          model: config.AI_MODEL,
          messages: conversation,
          ...(browserOnline ? { tools: BROWSER_TOOL_DEFINITIONS, tool_choice: "auto" } : {}),
        }),
      });

      const body = (await response.json()) as DeepSeekResponse;
      if (!response.ok) {
        throw new Error(body.error?.message || `DeepSeek API error (${response.status})`);
      }

      totalInputTokens += body.usage?.prompt_tokens ?? 0;
      totalOutputTokens += body.usage?.completion_tokens ?? 0;

      const assistantMsg = body.choices?.[0]?.message;
      if (!assistantMsg) {
        throw new Error("Empty response from DeepSeek.");
      }

      const toolCalls = assistantMsg.tool_calls;
      if (!toolCalls || toolCalls.length === 0) {
        finalText = assistantMsg.content?.trim() || "Done.";
        break;
      }

      conversation.push({
        role: "assistant",
        content: assistantMsg.content ?? null,
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls) {
        stepIndex += 1;
        const toolNameRaw = tc.function.name;
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = tc.function.arguments ? (JSON.parse(tc.function.arguments) as Record<string, unknown>) : {};
        } catch {
          parsedArgs = {};
        }

        const stepId = randomUUID();
        if (runId) {
          await db
            .update(schema.agentRuns)
            .set({ currentStep: stepIndex })
            .where(eq(schema.agentRuns.id, runId));

          hub.broadcastToWeb({
            type: "run_status",
            chatId,
            runId,
            status: "running",
            currentStep: stepIndex,
            maxSteps: config.AGENT_MAX_STEPS,
          });

          hub.broadcastToWeb({
            type: "step_event",
            chatId,
            runId,
            stepId,
            stepIndex,
            toolName: toolNameRaw,
            args: parsedArgs,
            status: "started",
          });
        }

        const parsedTool = BrowserToolNameSchema.safeParse(toolNameRaw);
        let resultOk = false;
        let resultData: unknown;
        let resultError: string | undefined;
        let screenshotDataUrl: string | undefined;

        if (!parsedTool.success || !browserId) {
          resultError = `Tool "${toolNameRaw}" is not available.`;
        } else {
          const toolRes = await hub.callBrowserTool(
            browserId,
            parsedTool.data as BrowserToolName,
            parsedArgs,
            runId ?? undefined,
          );
          resultOk = toolRes.ok;
          resultData = toolRes.data;
          resultError = toolRes.error;
          if (toolRes.screenshotBase64) {
            screenshotDataUrl = `data:image/png;base64,${toolRes.screenshotBase64}`;
          }
        }

        if (runId) {
          const [stepRow] = await db
            .insert(schema.actionSteps)
            .values({
              id: stepId,
              runId,
              stepIndex,
              toolName: toolNameRaw,
              argsJson: parsedArgs,
              resultJson: resultOk ? (resultData ?? { ok: true }) : null,
              screenshotDataUrl: screenshotDataUrl ?? null,
              error: resultError ?? null,
            })
            .returning();

          if (stepRow) createdSteps.push(stepRow);

          hub.broadcastToWeb({
            type: "step_event",
            chatId,
            runId,
            stepId,
            stepIndex,
            toolName: toolNameRaw,
            args: parsedArgs,
            status: resultOk ? "completed" : "failed",
            result: resultData,
            error: resultError,
            screenshotDataUrl,
          });
        }

        const toolContent = resultOk
          ? screenshotDataUrl
            ? JSON.stringify({ ok: true, screenshotCaptured: true })
            : truncateToolOutput(resultData ?? { ok: true })
          : JSON.stringify({ ok: false, error: resultError ?? "Tool execution failed" });

        conversation.push({
          role: "tool",
          tool_call_id: tc.id,
          content: toolContent,
        });
      }
    }

    if (!finalText) {
      finalText = "Reached the maximum number of tool steps for this turn.";
    }

    // Rough DeepSeek V3 pricing estimate ($0.27/M input, $1.10/M output)
    const estimatedCostUsd =
      (totalInputTokens / 1_000_000) * 0.27 + (totalOutputTokens / 1_000_000) * 1.1;

    const [assistantMessage] = await db
      .insert(schema.messages)
      .values({
        chatId,
        role: "assistant",
        content: finalText,
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        estimatedCostUsd,
      })
      .returning();

    await db
      .update(schema.chats)
      .set({ updatedAt: new Date() })
      .where(eq(schema.chats.id, chatId));

    if (runId) {
      await db
        .update(schema.agentRuns)
        .set({ status: "completed", endedAt: new Date() })
        .where(eq(schema.agentRuns.id, runId));

      hub.broadcastToWeb({
        type: "run_status",
        chatId,
        runId,
        status: "completed",
        currentStep: stepIndex,
        maxSteps: config.AGENT_MAX_STEPS,
      });
    }

    hub.broadcastToWeb({
      type: "chat_usage",
      chatId,
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      estimatedCostUsd,
    });

    if (!assistantMessage) {
      throw new Error("Failed to save assistant message.");
    }

    return { assistantMessage, steps: createdSteps };
  } catch (err) {
    if (runId) {
      await db
        .update(schema.agentRuns)
        .set({ status: "failed", endedAt: new Date() })
        .where(eq(schema.agentRuns.id, runId));

      hub.broadcastToWeb({
        type: "run_status",
        chatId,
        runId,
        status: "failed",
        currentStep: stepIndex,
        maxSteps: config.AGENT_MAX_STEPS,
      });
    }
    throw err;
  }
}
