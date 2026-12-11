import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { BrowserToolNameSchema, type BrowserToolName } from "@agent/shared";
import type { ServerConfig } from "../config.js";
import { schema, type Database } from "../db/index.js";
import type { UploadedImagePayload, WsHub } from "../ws/hub.js";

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

function buildToolDefinitions(multiBrowser: boolean) {
  const browserIdProp = multiBrowser
    ? {
        browserId: {
          type: "string",
          description:
            "Target browser ID from the list of online browsers. Omit to use the first online browser.",
        },
      }
    : {};

  return [
    {
      type: "function",
      function: {
        name: "list_tabs",
        description: "List all open tabs in the Chrome browser (id, title, url, active).",
        parameters: {
          type: "object",
          properties: { ...browserIdProp },
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "open_tab",
        description: "Open a new Chrome tab, optionally navigating to a URL and waiting for load.",
        parameters: {
          type: "object",
          properties: {
            ...browserIdProp,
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
            ...browserIdProp,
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
            ...browserIdProp,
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
        description: "Navigate the active tab (or specified tabId) to a URL and wait for load.",
        parameters: {
          type: "object",
          properties: {
            ...browserIdProp,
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
          "Read the page title, URL, visible text, and interactive elements (with ref IDs like e1, e2 for clicking/typing).",
        parameters: {
          type: "object",
          properties: {
            ...browserIdProp,
            tabId: { type: "integer", description: "Optional tab ID (defaults to active tab)" },
            includeIframes: { type: "boolean", description: "Include accessible iframes (default true)" },
          },
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "screenshot",
        description: "Capture a PNG screenshot of the visible tab.",
        parameters: {
          type: "object",
          properties: {
            ...browserIdProp,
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
            ...browserIdProp,
            ref: { type: "string", description: "Element ref from read_page (e.g. e1)" },
            tabId: { type: "integer", description: "Optional tab ID" },
            button: { type: "string", enum: ["left", "right"], description: "Mouse button (default left)" },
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
        description: "Type text into an input, textarea, or contenteditable element using its ref from read_page.",
        parameters: {
          type: "object",
          properties: {
            ...browserIdProp,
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
            ...browserIdProp,
            key: { type: "string", description: "Key name (e.g. Enter, Escape, Tab)" },
            modifiers: {
              type: "array",
              items: { type: "string", enum: ["Alt", "Control", "Meta", "Shift"] },
              description: "Optional modifier keys",
            },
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
            ...browserIdProp,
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
        description: "Scroll the page (or a specific element by ref) up, down, left, or right.",
        parameters: {
          type: "object",
          properties: {
            ...browserIdProp,
            direction: { type: "string", enum: ["up", "down", "left", "right"] },
            amount: { type: "integer", description: "Pixels to scroll (default 500)" },
            ref: { type: "string", description: "Optional scrollable container ref" },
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
        description: "Wait a number of milliseconds, or wait until specific text appears on the page.",
        parameters: {
          type: "object",
          properties: {
            ...browserIdProp,
            ms: { type: "integer", description: "Milliseconds to wait or timeout (default 1500, or 10000 when waiting for text)" },
            text: { type: "string", description: "Optional text to wait for on the page" },
            tabId: { type: "integer", description: "Optional tab ID" },
          },
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "request_image",
        description:
          "Ask the user to optionally upload an image when a form or task needs one. The user may upload an image (returning an imageId) or click Skip (not required). If skipped, continue the task without uploading an image.",
        parameters: {
          type: "object",
          properties: {
            prompt: {
              type: "string",
              description: "Short message telling the user what image is needed (e.g. 'Upload a cover image for the post (optional)').",
            },
            accept: {
              type: "string",
              description: "Accepted MIME types (default 'image/*').",
            },
          },
          required: ["prompt"],
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "upload_file",
        description:
          "Upload an image previously provided by the user (using its imageId from their message or from request_image) into a file input (<input type='file'>) element ref from read_page.",
        parameters: {
          type: "object",
          properties: {
            ...browserIdProp,
            ref: { type: "string", description: "File input element ref from read_page" },
            imageId: { type: "string", description: "Image ID (e.g. img_1) provided by the user or returned by request_image" },
            tabId: { type: "integer", description: "Optional tab ID" },
          },
          required: ["ref", "imageId"],
          additionalProperties: false,
        },
      },
    },
  ];
}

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
  browserMode?: "single" | "all";
  initialImages?: UploadedImagePayload[];
  config: ServerConfig;
  db: Database;
  hub: WsHub;
}): Promise<RunAgentResult> {
  const { chatId, browserId, browserMode = "single", initialImages = [], config, db, hub } = params;

  if (!config.DEEPSEEK_API_KEY) {
    throw new Error("DEEPSEEK_API_KEY is not configured on the server.");
  }

  const availableImages = new Map<string, UploadedImagePayload>();
  let imageCounter = 0;
  for (const img of initialImages) {
    imageCounter += 1;
    availableImages.set(`img_${imageCounter}`, img);
  }

  const historyRows = await db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.chatId, chatId))
    .orderBy(asc(schema.messages.createdAt));

  const activeRefFiles = await db
    .select()
    .from(schema.mdFiles)
    .where(eq(schema.mdFiles.inLibrary, true))
    .orderBy(asc(schema.mdFiles.createdAt));

  let referenceBlock = "";
  if (activeRefFiles.length > 0) {
    const parts: string[] = [];
    let totalChars = 0;
    const MAX_REF_CHARS = 24_000;
    for (const file of activeRefFiles) {
      if (totalChars >= MAX_REF_CHARS) break;
      const remaining = MAX_REF_CHARS - totalChars;
      const body =
        file.content.length > remaining
          ? `${file.content.slice(0, remaining)}\n... [truncated]`
          : file.content;
      parts.push(`### ${file.name}\n${body}`);
      totalChars += body.length;
    }
    referenceBlock = `\n\n## User Reference Documents (.md)\nFollow these reference instructions, playbooks, and context carefully:\n\n${parts.join("\n\n---\n\n")}`;
  }

  const onlineBrowsers = hub.getOnlineBrowsers();
  const isMulti = browserMode === "all";
  const hasTools = isMulti
    ? onlineBrowsers.length > 0
    : Boolean(browserId && hub.isBrowserOnline(browserId));

  const primaryBrowserId = isMulti ? (onlineBrowsers[0]?.id ?? null) : browserId;

  let runId: string | null = null;
  if (primaryBrowserId) {
    const [run] = await db
      .insert(schema.agentRuns)
      .values({
        chatId,
        browserId: primaryBrowserId,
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

  let systemPrompt: string;
  if (isMulti && hasTools) {
    const browserList = onlineBrowsers.map((b) => `- ${b.name} (browserId: "${b.id}")`).join("\n");
    systemPrompt = [
      "You are Personal Browser Agent operating in MULTI-BROWSER mode across all connected Chrome browsers.",
      "Online browsers available right now:",
      browserList,
      "Pass `browserId` to any browser tool to target a specific browser. You can inspect or coordinate work across multiple browsers in parallel.",
      "Always call `read_page` first to discover element ref IDs (e.g. e1, e2) before clicking or typing.",
      "Be concise, accurate, and format your final answers in clean Markdown.",
    ].join("\n");
  } else if (hasTools) {
    systemPrompt = [
      "You are Personal Browser Agent, a helpful AI assistant connected directly to the user's live Chrome browser.",
      "You can inspect tabs, navigate, read pages, click elements, type into forms, press keys, select dropdowns, scroll, wait for text, and take screenshots.",
      "When interacting with a page, call `read_page` first to discover element ref IDs (like e1, e2) before clicking or typing.",
      "Be concise, accurate, and format your final answers in clean Markdown.",
    ].join("\n");
  } else {
    systemPrompt = [
      "You are Personal Browser Agent, a helpful AI assistant.",
      "No paired Chrome browser is currently online for this chat, so browser tools are unavailable right now.",
      "Answer the user's question helpfully in clean Markdown, and if they asked to control their browser, let them know to select an online paired browser.",
    ].join("\n");
  }

  const imageHintBlock =
    availableImages.size > 0
      ? `\n\n## Attached Images Ready for Upload\nThe user attached these images that you can upload to any <input type="file"> using upload_file(ref, imageId):\n${Array.from(availableImages.entries())
          .map(([id, img]) => `- ${id}: ${img.fileName} (${img.mimeType})`)
          .join("\n")}`
      : `\n\nIf a page or task needs an image upload and the user hasn't provided one yet, call request_image(prompt) to ask them. The user can upload an image or click Skip; if they skip, continue the task without uploading an image.`;

  const conversation: ChatCompletionMessage[] = [
    { role: "system", content: `${systemPrompt}${referenceBlock}${imageHintBlock}` },
    ...historyRows.slice(-20).map((m) => ({
      role: m.role as "user" | "assistant",
      content: m.content,
    })),
  ];

  const tools = hasTools ? buildToolDefinitions(isMulti) : undefined;
  const baseUrl = config.DEEPSEEK_BASE_URL.replace(/\/$/, "");
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let stepIndex = 0;
  let finalText = "";
  const createdSteps: Array<typeof schema.actionSteps.$inferSelect> = [];

  const controller = new AbortController();
  const controlRunId = runId ?? randomUUID();
  hub.registerActiveRun(chatId, controlRunId, controller);

  let wasStopped = false;

  try {
    for (let iteration = 0; iteration < config.AGENT_MAX_STEPS; iteration += 1) {
      if (controller.signal.aborted) {
        wasStopped = true;
        break;
      }

      let response: Response;
      try {
        response = await fetch(`${baseUrl}/v1/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${config.DEEPSEEK_API_KEY}`,
          },
          body: JSON.stringify({
            model: config.AI_MODEL,
            messages: conversation,
            ...(tools ? { tools, tool_choice: "auto" } : {}),
          }),
          signal: controller.signal,
        });
      } catch (fetchErr) {
        if (controller.signal.aborted) {
          wasStopped = true;
          break;
        }
        throw fetchErr;
      }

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
        if (controller.signal.aborted) {
          wasStopped = true;
          break;
        }
        stepIndex += 1;
        const toolNameRaw = tc.function.name;
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = tc.function.arguments ? (JSON.parse(tc.function.arguments) as Record<string, unknown>) : {};
        } catch {
          parsedArgs = {};
        }

        const requestedBrowserId =
          isMulti && typeof parsedArgs.browserId === "string" && parsedArgs.browserId.trim()
            ? parsedArgs.browserId.trim()
            : primaryBrowserId;

        const targetBrowserInfo = onlineBrowsers.find((b) => b.id === requestedBrowserId);
        const toolArgsWithoutBrowser = { ...parsedArgs };
        delete toolArgsWithoutBrowser.browserId;

        const displayArgs: Record<string, unknown> = {
          ...toolArgsWithoutBrowser,
          ...(isMulti && targetBrowserInfo ? { _browser: targetBrowserInfo.name } : {}),
        };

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
            args: displayArgs,
            status: "started",
          });
        }

        const parsedTool = BrowserToolNameSchema.safeParse(toolNameRaw);
        let resultOk = false;
        let resultData: unknown;
        let resultError: string | undefined;
        let screenshotDataUrl: string | undefined;

        if (toolNameRaw === "request_image") {
          const promptText =
            typeof parsedArgs.prompt === "string" && parsedArgs.prompt.trim()
              ? parsedArgs.prompt.trim()
              : "Please upload an image (or click Skip to continue without one).";
          const accept = typeof parsedArgs.accept === "string" ? parsedArgs.accept : "image/*";

          const userRes = await hub.requestUserImage(
            chatId,
            runId ?? "chat",
            promptText,
            accept,
          );

          if (userRes.skipped || !userRes.image) {
            resultOk = true;
            resultData = {
              skipped: true,
              message: "User skipped image upload. Continue the task without uploading an image.",
            };
          } else {
            imageCounter += 1;
            const imageId = `img_${imageCounter}`;
            availableImages.set(imageId, userRes.image);
            resultOk = true;
            resultData = {
              skipped: false,
              imageId,
              fileName: userRes.image.fileName,
              mimeType: userRes.image.mimeType,
            };
          }
        } else if (toolNameRaw === "upload_file") {
          const imageId = typeof toolArgsWithoutBrowser.imageId === "string" ? toolArgsWithoutBrowser.imageId : "";
          const storedImg = availableImages.get(imageId);
          if (!storedImg) {
            resultError = `Image "${imageId}" not found. Call request_image first to ask the user for an image.`;
          } else if (!requestedBrowserId) {
            resultError = "No online browser available for upload_file.";
          } else {
            displayArgs.fileName = storedImg.fileName;
            const toolRes = await hub.callBrowserTool(
              requestedBrowserId,
              "upload_file",
              {
                ref: toolArgsWithoutBrowser.ref,
                fileName: storedImg.fileName,
                mimeType: storedImg.mimeType,
                dataBase64: storedImg.dataBase64,
                ...(toolArgsWithoutBrowser.tabId !== undefined ? { tabId: toolArgsWithoutBrowser.tabId } : {}),
              },
              runId ?? undefined,
            );
            resultOk = toolRes.ok;
            resultData = toolRes.data;
            resultError = toolRes.error;
          }
        } else if (!parsedTool.success || !requestedBrowserId) {
          resultError = `Tool "${toolNameRaw}" is not available.`;
        } else {
          const toolRes = await hub.callBrowserTool(
            requestedBrowserId,
            parsedTool.data as BrowserToolName,
            toolArgsWithoutBrowser,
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
              argsJson: displayArgs,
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
            args: displayArgs,
            status: resultOk ? "completed" : "failed",
            result: resultData,
            error: resultError,
            screenshotDataUrl,
          });
        }

        const toolContent = resultOk
          ? screenshotDataUrl
            ? JSON.stringify({ ok: true, screenshotCaptured: true, ...(typeof resultData === "object" && resultData ? resultData : {}) })
            : truncateToolOutput(resultData ?? { ok: true })
          : JSON.stringify({ ok: false, error: resultError ?? "Tool execution failed" });

        conversation.push({
          role: "tool",
          tool_call_id: tc.id,
          content: toolContent,
        });
      }
    }

    if (wasStopped) {
      finalText = finalText || "_Stopped by user._";
    } else if (!finalText) {
      finalText = "Reached the maximum number of tool steps for this turn.";
    }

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

    const finalRunStatus = wasStopped ? "stopped" : "completed";
    if (runId) {
      await db
        .update(schema.agentRuns)
        .set({ status: finalRunStatus, endedAt: new Date() })
        .where(eq(schema.agentRuns.id, runId));

      hub.broadcastToWeb({
        type: "run_status",
        chatId,
        runId,
        status: finalRunStatus,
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
  } finally {
    hub.clearActiveRun(chatId, controlRunId);
  }
}
