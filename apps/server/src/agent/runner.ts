import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, ilike, inArray } from "drizzle-orm";
import { BrowserToolNameSchema, type BrowserToolName } from "@agent/shared";
import type { ServerConfig } from "../config.js";
import { schema, type Database } from "../db/index.js";
import type { UploadedImagePayload, WsHub } from "../ws/hub.js";
import { decodeBase64Payload, getLibraryFile, saveLibraryFile, toLibraryFileDto } from "../files/library.js";
import {
  appendPdfPage,
  createPdfBuffer,
  ensurePdfName,
  extractPdfPages,
  fillPdfForm,
  getPdfPageCount,
  listPdfFormFields,
  mergePdfBuffers,
  removePdfPages,
  rotatePdfPages,
  stampPdfText,
} from "../files/pdf.js";
import { sendOutboundEmail } from "../mail/send.js";
import { getMailSettingsRow, toMailSettingsDto } from "../mail/settings.js";
import {
  attachBrowserContextToResult,
  resolveBrowserTarget,
  type OnlineBrowserInfo,
} from "./browser-target.js";
import {
  compactSupersededReadPages,
  estimateDeepSeekCostUsd,
  extractFileExcerpt,
  formatReadPageForModel,
  trimChatHistory,
  truncateJsonOutput,
} from "./token-opt.js";

interface ToolCallObject {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

interface ChatCompletionMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_call_id?: string;
  tool_calls?: ToolCallObject[];
}

interface DeepSeekStreamChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      tool_calls?: Array<{
        index: number;
        id?: string;
        type?: "function";
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_cache_hit_tokens?: number;
    prompt_cache_miss_tokens?: number;
  };
  error?: {
    message?: string;
  };
}

const APPROVAL_REQUIRED_TOOLS = new Set([
  "click",
  "type_text",
  "press_key",
  "select_option",
  "upload_file",
  "send_email",
]);

function buildToolDefinitions(options: {
  hasBrowserTools: boolean;
  multiBrowser: boolean;
  canSendEmail: boolean;
}) {
  const { hasBrowserTools, multiBrowser, canSendEmail } = options;
  const browserIdProp = multiBrowser
    ? {
        browserId: {
          type: "string",
          description:
            "Target browser ID (UUID) or exact browser name from the online browsers list. Required when 2 or more browsers are online (except list_tabs, which lists all browsers if omitted).",
        },
      }
    : {};

  const browserTools = hasBrowserTools
    ? [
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
              "Read page title, URL, visible text, and interactive elements (ref IDs like e1, e2). Defaults to compact text to save tokens; pass detail:'full' for complete JSON + coordinates.",
            parameters: {
              type: "object",
              properties: {
                ...browserIdProp,
                tabId: { type: "integer", description: "Optional tab ID (defaults to active tab)" },
                includeIframes: { type: "boolean", description: "Include accessible iframes (default true)" },
                detail: {
                  type: "string",
                  enum: ["compact", "full"],
                  description: "compact (default, token-efficient) or full (complete JSON with rect coordinates)",
                },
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
                requiresApproval: { type: "boolean", description: "Set true before irreversible actions like submit/purchase/delete" },
                approvalReason: { type: "string", description: "Short reason shown to the user if approval is requested" },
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
                requiresApproval: { type: "boolean" },
                approvalReason: { type: "string" },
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
              "Ask the user to optionally upload an image when a form or task needs one. The user may upload an image (returning an imageId) or click Skip (not required). If skipped, continue without uploading an image.",
            parameters: {
              type: "object",
              properties: {
                prompt: {
                  type: "string",
                  description: "Short message telling the user what image is needed (e.g. 'Upload a cover image (optional)').",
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
              "Upload an image (imageId) OR a saved library file / PDF (libraryFileId) into a webpage <input type='file'> element ref from read_page.",
            parameters: {
              type: "object",
              properties: {
                ...browserIdProp,
                ref: { type: "string", description: "File input element ref from read_page" },
                imageId: { type: "string", description: "Image ID (e.g. img_1) provided by the user or returned by request_image" },
                libraryFileId: { type: "string", description: "Saved library file UUID (PDF, doc, etc.) from list_files, request_file, create_pdf, or edit_pdf" },
                tabId: { type: "integer", description: "Optional tab ID" },
              },
              required: ["ref"],
              additionalProperties: false,
            },
          },
        },
      ]
    : [];

  const emailTools = [
    {
      type: "function",
      function: {
        name: "list_emails",
        description:
          "List recent received (inbound) and sent (outbound) emails. Optionally filter by recipient address (toAddress).",
        parameters: {
          type: "object",
          properties: {
            direction: { type: "string", enum: ["all", "inbound", "outbound"], description: "Filter by direction (default all)" },
            toAddress: { type: "string", description: "Optional recipient email address to filter by (e.g. signup123@marspanel.app)" },
            limit: { type: "integer", description: "Max emails to return (default 15, max 50)" },
          },
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "read_email",
        description: "Read the full body (plain text / HTML) of a specific email by its ID from list_emails.",
        parameters: {
          type: "object",
          properties: {
            id: { type: "string", description: "Email UUID from list_emails" },
          },
          required: ["id"],
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "delete_email",
        description:
          "Delete a specific email by its UUID from list_emails, or pass deleteAll: true to clear all stored emails (or filter by direction).",
        parameters: {
          type: "object",
          properties: {
            id: { type: "string", description: "Email UUID to delete" },
            deleteAll: { type: "boolean", description: "Set true to delete all emails (optionally matching direction)" },
            direction: { type: "string", enum: ["inbound", "outbound"], description: "Optional direction filter when deleteAll is true" },
          },
          additionalProperties: false,
        },
      },
    },
    ...(canSendEmail
      ? [
          {
            type: "function",
            function: {
              name: "send_email",
              description:
                "Send an email. Prefer SMTP configured in Settings. Attach library files with attachmentIds (PDFs, etc).",
              parameters: {
                type: "object",
                properties: {
                  to: { type: "string", description: "Recipient email address(es), comma-separated" },
                  subject: { type: "string", description: "Email subject line" },
                  body: { type: "string", description: "Email body content" },
                  from: { type: "string", description: "Optional sender email address" },
                  html: { type: "boolean", description: "Send body as HTML instead of plain text" },
                  attachmentIds: {
                    type: "array",
                    items: { type: "string" },
                    description: "Library file UUIDs to attach",
                  },
                },
                required: ["to", "subject", "body"],
                additionalProperties: false,
              },
            },
          },
        ]
      : []),
  ];

  const fileTools = [
    {
      type: "function",
      function: {
        name: "request_file",
        description:
          "Ask the user to upload a PDF or other file, save it to the library for later use, and return its file id plus a text preview.",
        parameters: {
          type: "object",
          properties: {
            prompt: { type: "string", description: "What file you need and why" },
            accept: { type: "string", description: "Optional accept attribute, e.g. application/pdf,.pdf" },
          },
          required: ["prompt"],
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "list_files",
        description: "List saved library files (PDFs and other uploads) with ids, names, and sizes.",
        parameters: { type: "object", properties: {}, additionalProperties: false },
      },
    },
    {
      type: "function",
      function: {
        name: "read_file",
        description:
          "Read extracted text (plus PDF pageCount & formFields) from a saved library file. Pass query to search inside long PDFs, or offset/limit to paginate.",
        parameters: {
          type: "object",
          properties: {
            id: { type: "string", description: "Library file UUID" },
            query: { type: "string", description: "Optional keyword search inside the file to return matching excerpts only" },
            offset: { type: "integer", description: "Optional character offset (default 0)" },
            limit: { type: "integer", description: "Optional max characters to return (500-12000, default 6000)" },
          },
          required: ["id"],
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "create_pdf",
        description:
          "Create a clean multi-page PDF from a title and paragraphs (supports #, ##, ### headings, - bullet lists, 1. numbered lists, and --- rules), then save it in the file library.",
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", description: "File name, with or without .pdf" },
            title: { type: "string", description: "Document title" },
            paragraphs: { type: "array", items: { type: "string" }, description: "Body paragraphs or light markdown blocks" },
          },
          required: ["name", "title", "paragraphs"],
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "edit_pdf",
        description:
          "Edit a saved PDF and save the result as a new library file: append_page, stamp_text, merge, extract_pages, remove_pages, rotate_pages, or fill_form (call read_file first to inspect formFields and pageCount).",
        parameters: {
          type: "object",
          properties: {
            id: { type: "string", description: "Source PDF library file UUID" },
            action: {
              type: "string",
              enum: [
                "append_page",
                "stamp_text",
                "merge",
                "extract_pages",
                "remove_pages",
                "rotate_pages",
                "fill_form",
              ],
            },
            outputName: { type: "string", description: "Optional output filename" },
            paragraphs: { type: "array", items: { type: "string" }, description: "Paragraphs for append_page" },
            text: { type: "string", description: "Text to stamp for stamp_text" },
            page: { type: "integer", description: "0-based page index for stamp_text" },
            pages: { type: "array", items: { type: "integer" }, description: "0-based page indices for extract_pages, remove_pages, or rotate_pages" },
            angle: { type: "integer", description: "Rotation angle in degrees (90, 180, 270) for rotate_pages" },
            fields: { type: "object", additionalProperties: { type: "string" }, description: "Field name -> value map for fill_form" },
            flatten: { type: "boolean", description: "Flatten form fields after fill_form (default false)" },
            x: { type: "number" },
            y: { type: "number" },
            fontSize: { type: "integer" },
            mergeIds: { type: "array", items: { type: "string" }, description: "Additional PDF ids to merge after the source" },
          },
          required: ["id", "action"],
          additionalProperties: false,
        },
      },
    },
  ];

  const utilityTools = [
    {
      type: "function",
      function: {
        name: "ask_user",
        description:
          "Ask the user a clarifying question or request missing info (e.g. OTP, choice, preference) and wait for their reply.",
        parameters: {
          type: "object",
          properties: {
            question: { type: "string", description: "Clear question for the user" },
          },
          required: ["question"],
          additionalProperties: false,
        },
      },
    },
    {
      type: "function",
      function: {
        name: "save_memory",
        description:
          "Save a persistent fact, preference, or workflow instruction to long-term memory for future chats.",
        parameters: {
          type: "object",
          properties: {
            content: { type: "string", description: "Concise fact or instruction to remember (max 2000 chars)" },
          },
          required: ["content"],
          additionalProperties: false,
        },
      },
    },
  ];

  return [...browserTools, ...emailTools, ...fileTools, ...utilityTools];
}

async function streamDeepSeekCompletion(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: ChatCompletionMessage[];
  tools: ReturnType<typeof buildToolDefinitions>;
  signal: AbortSignal;
  onDelta: (delta: string) => void;
}): Promise<{
  content: string;
  toolCalls: ToolCallObject[];
  inputTokens: number;
  cacheHitTokens: number;
  outputTokens: number;
}> {
  const { baseUrl, apiKey, model, messages, tools, signal, onDelta } = params;

  const response = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      stream: true,
      stream_options: { include_usage: true },
      ...(tools.length > 0 ? { tools, tool_choice: "auto" } : {}),
    }),
    signal,
  });

  if (!response.ok) {
    const errBody = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(errBody.error?.message || `DeepSeek API error (${response.status})`);
  }

  if (!response.body) {
    throw new Error("Empty response stream from DeepSeek.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let inputTokens = 0;
  let cacheHitTokens = 0;
  let outputTokens = 0;
  const toolCallsMap = new Map<number, ToolCallObject>();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let nlIdx: number;
    while ((nlIdx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nlIdx).trim();
      buffer = buffer.slice(nlIdx + 1);
      if (!line || !line.startsWith("data:")) continue;
      const dataStr = line.slice(5).trim();
      if (dataStr === "[DONE]") continue;

      let parsed: DeepSeekStreamChunk;
      try {
        parsed = JSON.parse(dataStr) as DeepSeekStreamChunk;
      } catch {
        continue;
      }

      if (parsed.error?.message) {
        throw new Error(parsed.error.message);
      }

      if (parsed.usage) {
        inputTokens += parsed.usage.prompt_tokens ?? 0;
        cacheHitTokens += parsed.usage.prompt_cache_hit_tokens ?? 0;
        outputTokens += parsed.usage.completion_tokens ?? 0;
      }

      const delta = parsed.choices?.[0]?.delta;
      if (!delta) continue;

      if (delta.content) {
        content += delta.content;
        onDelta(delta.content);
      }

      if (delta.tool_calls) {
        for (const tc of delta.tool_calls) {
          const existing = toolCallsMap.get(tc.index) ?? {
            id: tc.id || `call_${tc.index}`,
            type: "function" as const,
            function: { name: "", arguments: "" },
          };
          if (tc.id) existing.id = tc.id;
          if (tc.function?.name) existing.function.name += tc.function.name;
          if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
          toolCallsMap.set(tc.index, existing);
        }
      }
    }
  }

  const toolCalls = Array.from(toolCallsMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, v]) => v);

  return { content, toolCalls, inputTokens, cacheHitTokens, outputTokens };
}

export interface RunAgentResult {
  assistantMessage: typeof schema.messages.$inferSelect;
  steps: Array<typeof schema.actionSteps.$inferSelect>;
}

export async function runAgentTurn(params: {
  chatId: string;
  browserId: string | null;
  browserMode?: "single" | "all";
  approvalMode?: "ask_first" | "auto";
  initialImages?: UploadedImagePayload[];
  initialLibraryFileIds?: string[];
  config: ServerConfig;
  db: Database;
  hub: WsHub;
}): Promise<RunAgentResult> {
  const {
    chatId,
    browserId,
    browserMode = "single",
    approvalMode = "auto",
    initialImages = [],
    initialLibraryFileIds = [],
    config,
    db,
    hub,
  } = params;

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

  const memoryRows = await db
    .select()
    .from(schema.memories)
    .orderBy(desc(schema.memories.createdAt))
    .limit(30);

  const memoryBlock =
    memoryRows.length > 0
      ? `\n\n## Persistent Long-Term Memories\n${memoryRows
          .reverse()
          .map((m) => `- ${m.content}`)
          .join("\n")}`
      : "";

  const onlineBrowsers = hub.getOnlineBrowsers();
  const isMulti = browserMode === "all";
  const hasTools = isMulti
    ? onlineBrowsers.length > 0
    : Boolean(browserId && hub.isBrowserOnline(browserId));
  const mailRow = await getMailSettingsRow(db);
  const mail = toMailSettingsDto(mailRow, config);
  const canSendEmail = mail.canSend;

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
    const browserList = onlineBrowsers.map((b) => `- "${b.name}" (browserId: "${b.id}")`).join("\n");
    systemPrompt = [
      "You are Personal Browser Agent operating in MULTI-BROWSER mode across multiple connected Chrome browsers.",
      "Online browsers available right now:",
      browserList,
      "CRITICAL MULTI-BROWSER RULES:",
      "- Always pass `browserId` (UUID or exact browser name) to every browser tool when 2+ browsers are online, except `list_tabs` which can omit `browserId` to list tabs across all online browsers.",
      "- Each browser has its own independent `tabId` integers and element `ref` IDs (e.g. e1, e2). NEVER reuse a `tabId` or `ref` from one browser on a different browser.",
      "- Call `read_page` before clicking/typing (compact by default; pass `detail: \"full\"` if you need full JSON/coordinates).",
      "- Batch independent `type_text` / `select_option` calls on the same page into ONE response instead of one field per turn.",
      "Be concise, accurate, and format your final answers in clean Markdown.",
    ].join("\n");
  } else if (hasTools) {
    const selectedName = onlineBrowsers.find((b) => b.id === browserId)?.name ?? "Chrome";
    systemPrompt = [
      `You are Personal Browser Agent, a helpful AI assistant connected exclusively to the user's Chrome browser "${selectedName}" (browserId: "${browserId}").`,
      "You can inspect tabs, navigate, read pages, click elements, type into forms, press keys, select dropdowns, scroll, wait for text, upload files, and take screenshots.",
      "When interacting with a page, call `read_page` first (compact by default; pass `detail: \"full\"` if you need full JSON/coordinates).",
      "Batch independent `type_text` / `select_option` calls on the same page into ONE response instead of one field per turn.",
      "Be concise, accurate, and format your final answers in clean Markdown.",
    ].join("\n");
  } else {
    systemPrompt = [
      "You are Personal Browser Agent, a helpful AI assistant.",
      "No paired Chrome browser is currently online for this chat, so browser tools are unavailable right now.",
      "You still have access to Email, the file library, Memory (`save_memory`), and `ask_user` tools.",
      "Answer the user's question helpfully in clean Markdown, and if they asked to control Chrome, let them know to select an online paired browser.",
    ].join("\n");
  }

  // Keep static instructions in the system prompt for DeepSeek automatic context caching;
  // put per-turn attached images & library files into the latest user message instead.
  const staticImageHint = hasTools
    ? `\n\nIf a page needs an image upload and the user hasn't provided one yet, call request_image(prompt) to ask them. The user can upload an image or click Skip.`
    : "";

  const fromDomain = (mail.fromEmail || config.POSTAL_FROM_EMAIL || "").split("@")[1];
  const emailHintBlock = canSendEmail
    ? `\n\nEmail sending is available via ${mail.smtpConfigured ? "SMTP" : "Postal"} (default sender: ${mail.fromEmail || config.POSTAL_FROM_EMAIL || "configured"}). Attach library files with send_email(..., attachmentIds).${
        fromDomain
          ? ` Incoming mail is synced over IMAP when configured. You can also list_emails / read_email.`
          : mail.imapConfigured
            ? " Incoming mail is synced over IMAP. Use list_emails / read_email."
            : " Use list_emails / read_email for stored messages."
      }`
    : `\n\nYou can check stored emails via list_emails / read_email. Configure SMTP in Settings to send mail.`;

  const attachedLibraryRows =
    initialLibraryFileIds.length > 0
      ? await db
          .select({
            id: schema.libraryFiles.id,
            name: schema.libraryFiles.name,
            mimeType: schema.libraryFiles.mimeType,
            sizeBytes: schema.libraryFiles.sizeBytes,
            extractedText: schema.libraryFiles.extractedText,
            source: schema.libraryFiles.source,
            createdAt: schema.libraryFiles.createdAt,
            updatedAt: schema.libraryFiles.updatedAt,
          })
          .from(schema.libraryFiles)
          .where(inArray(schema.libraryFiles.id, initialLibraryFileIds))
      : [];

  const fileHintBlock = `\n\n## File library
Use request_file to ask the user for a PDF or other file (it is automatically saved to the library for future use; the user can also pick an already-saved file). Use list_files / read_file (supports query search and offset/limit pagination, plus PDF pageCount & formFields), create_pdf (supports markdown headings/lists), and edit_pdf (append_page, stamp_text, merge, extract_pages, remove_pages, rotate_pages, fill_form). You can email saved files with send_email(..., attachmentIds) or upload them to web forms with upload_file(ref, libraryFileId).`;

  const turnAttachmentNotes: string[] = [];
  if (availableImages.size > 0) {
    turnAttachmentNotes.push(
      `[Attached Images Ready for upload_file(ref, imageId):\n${Array.from(availableImages.entries())
        .map(([id, img]) => `- ${id}: ${img.fileName} (${img.mimeType})`)
        .join("\n")}]`,
    );
  }
  if (attachedLibraryRows.length > 0) {
    turnAttachmentNotes.push(
      `[Attached Library Files:\n${attachedLibraryRows
        .map((f) => {
          const preview = f.extractedText ? f.extractedText.slice(0, 600) : "(no extracted text)";
          return `- ${f.id}: ${f.name} (${f.mimeType}, ${f.sizeBytes} bytes)\n  Preview: ${preview}`;
        })
        .join("\n")}]`,
    );
  }

  const trimmedHistory = trimChatHistory(
    historyRows.map((m) => ({ role: m.role as "user" | "assistant", content: m.content })),
  );
  if (turnAttachmentNotes.length > 0 && trimmedHistory.length > 0) {
    const lastIdx = trimmedHistory.length - 1;
    const last = trimmedHistory[lastIdx]!;
    if (last.role === "user") {
      trimmedHistory[lastIdx] = {
        role: "user",
        content: `${last.content}\n\n${turnAttachmentNotes.join("\n\n")}`,
      };
    }
  }

  const conversation: ChatCompletionMessage[] = [
    {
      role: "system",
      content: `${systemPrompt}${referenceBlock}${memoryBlock}${staticImageHint}${emailHintBlock}${fileHintBlock}`,
    },
    ...trimmedHistory,
  ];

  const tools = buildToolDefinitions({ hasBrowserTools: hasTools, multiBrowser: isMulti, canSendEmail });
  const baseUrl = config.DEEPSEEK_BASE_URL.replace(/\/$/, "");
  let totalInputTokens = 0;
  let totalCacheHitTokens = 0;
  let totalOutputTokens = 0;
  let stepIndex = 0;
  let finalText = "";
  const createdSteps: Array<typeof schema.actionSteps.$inferSelect> = [];
  const streamMessageId = randomUUID();
  const readPageMetaByToolCallId = new Map<string, { key: string; url: string; title: string }>();
  const failureCountsBySig = new Map<string, number>();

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

      let streamedText = "";
      let streamResult: {
        content: string;
        toolCalls: ToolCallObject[];
        inputTokens: number;
        cacheHitTokens: number;
        outputTokens: number;
      };

      const outboundMessages = compactSupersededReadPages(conversation, readPageMetaByToolCallId);

      try {
        streamResult = await streamDeepSeekCompletion({
          baseUrl,
          apiKey: config.DEEPSEEK_API_KEY,
          model: config.AI_MODEL,
          messages: outboundMessages,
          tools,
          signal: controller.signal,
          onDelta: (delta) => {
            streamedText += delta;
            hub.broadcastToWeb({
              type: "chat_stream_delta",
              chatId,
              messageId: streamMessageId,
              delta,
              done: false,
            });
          },
        });
      } catch (fetchErr) {
        if (controller.signal.aborted) {
          wasStopped = true;
          if (streamedText.trim()) finalText = streamedText;
          break;
        }
        throw fetchErr;
      }

      totalInputTokens += streamResult.inputTokens;
      totalCacheHitTokens += streamResult.cacheHitTokens;
      totalOutputTokens += streamResult.outputTokens;

      const toolCalls = streamResult.toolCalls;
      if (toolCalls.length === 0) {
        finalText = streamResult.content.trim() || "Done.";
        hub.broadcastToWeb({
          type: "chat_stream_delta",
          chatId,
          messageId: streamMessageId,
          delta: "",
          done: true,
        });
        break;
      }

      if (streamedText) {
        hub.broadcastToWeb({
          type: "chat_stream_delta",
          chatId,
          messageId: streamMessageId,
          delta: "",
          done: true,
        });
      }

      conversation.push({
        role: "assistant",
        content: streamResult.content || null,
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

        const parsedTool = BrowserToolNameSchema.safeParse(toolNameRaw);
        const isBrowserAction = parsedTool.success || toolNameRaw === "upload_file";
        const currentOnlineBrowsers = hub.getOnlineBrowsers();
        const browserResolution = isBrowserAction
          ? resolveBrowserTarget({
              isMulti,
              primaryBrowserId,
              requestedTarget: parsedArgs.browserId,
              toolName: toolNameRaw,
              onlineBrowsers: currentOnlineBrowsers,
            })
          : null;

        let targetBrowserInfo: OnlineBrowserInfo | undefined;
        if (browserResolution?.kind === "single") {
          targetBrowserInfo = browserResolution.browser;
        }

        const toolArgsWithoutBrowser = { ...parsedArgs };
        delete toolArgsWithoutBrowser.browserId;

        const browserLabel =
          browserResolution?.kind === "all"
            ? `All (${browserResolution.browsers.length} browsers)`
            : targetBrowserInfo && (isMulti || currentOnlineBrowsers.length > 1)
              ? targetBrowserInfo.name
              : undefined;

        const displayArgs: Record<string, unknown> = {
          ...toolArgsWithoutBrowser,
          ...(browserLabel ? { _browser: browserLabel } : {}),
        };

        const stepId = randomUUID();
        const needsApproval =
          (approvalMode === "ask_first" && APPROVAL_REQUIRED_TOOLS.has(toolNameRaw)) ||
          Boolean(parsedArgs.requiresApproval);
        const approvalReason =
          typeof parsedArgs.approvalReason === "string" && parsedArgs.approvalReason.trim()
            ? parsedArgs.approvalReason.trim()
            : undefined;

        if (runId) {
          await db
            .update(schema.agentRuns)
            .set({ currentStep: stepIndex })
            .where(eq(schema.agentRuns.id, runId));

          hub.broadcastToWeb({
            type: "run_status",
            chatId,
            runId,
            status: needsApproval ? "awaiting_approval" : "running",
            currentStep: stepIndex,
            maxSteps: config.AGENT_MAX_STEPS,
          });
        }

        let approved = true;
        let approvalStatus: "none" | "approved" | "rejected" = "none";

        if (needsApproval) {
          hub.broadcastToWeb({
            type: "step_event",
            chatId,
            runId: runId ?? controlRunId,
            stepId,
            stepIndex,
            toolName: toolNameRaw,
            args: displayArgs,
            status: "awaiting_approval",
            approvalStatus: "pending",
            approvalReason,
          });

          if (runId) {
            await db
              .update(schema.agentRuns)
              .set({ status: "awaiting_approval" })
              .where(eq(schema.agentRuns.id, runId));
          }

          approved = await hub.requestApproval(
            chatId,
            runId ?? controlRunId,
            stepId,
            toolNameRaw,
            displayArgs,
            approvalReason,
          );
          approvalStatus = approved ? "approved" : "rejected";

          if (runId) {
            await db
              .update(schema.agentRuns)
              .set({ status: "running" })
              .where(eq(schema.agentRuns.id, runId));
            hub.broadcastToWeb({
              type: "run_status",
              chatId,
              runId,
              status: "running",
              currentStep: stepIndex,
              maxSteps: config.AGENT_MAX_STEPS,
            });
          }
        }

        if (controller.signal.aborted) {
          wasStopped = true;
          break;
        }

        hub.broadcastToWeb({
          type: "step_event",
          chatId,
          runId: runId ?? controlRunId,
          stepId,
          stepIndex,
          toolName: toolNameRaw,
          args: displayArgs,
          status: "started",
          approvalStatus,
        });

        let resultOk = false;
        let resultData: unknown;
        let resultError: string | undefined;
        let screenshotDataUrl: string | undefined;
        const callSignature = `${toolNameRaw}:${JSON.stringify(parsedArgs)}`;
        const priorFailures = failureCountsBySig.get(callSignature) ?? 0;

        if (!approved) {
          resultOk = false;
          resultError = "Action rejected by user.";
        } else if (priorFailures >= 3) {
          resultOk = false;
          resultError = `Stopped retrying "${toolNameRaw}" after 3 identical failed attempts. Try a different approach or ask the user.`;
        } else if (toolNameRaw === "ask_user") {
          const question =
            typeof parsedArgs.question === "string" && parsedArgs.question.trim()
              ? parsedArgs.question.trim()
              : "Please provide input to continue.";
          if (runId) {
            await db
              .update(schema.agentRuns)
              .set({ status: "awaiting_user" })
              .where(eq(schema.agentRuns.id, runId));
            hub.broadcastToWeb({
              type: "run_status",
              chatId,
              runId,
              status: "awaiting_user",
              currentStep: stepIndex,
              maxSteps: config.AGENT_MAX_STEPS,
            });
          }

          const replyRes = await hub.requestUserAnswer(chatId, runId ?? controlRunId, question);
          if (runId) {
            await db
              .update(schema.agentRuns)
              .set({ status: "running" })
              .where(eq(schema.agentRuns.id, runId));
            hub.broadcastToWeb({
              type: "run_status",
              chatId,
              runId,
              status: "running",
              currentStep: stepIndex,
              maxSteps: config.AGENT_MAX_STEPS,
            });
          }
          resultOk = true;
          resultData = replyRes.skipped
            ? { skipped: true, message: "User skipped the question." }
            : { skipped: false, answer: replyRes.answer };
        } else if (toolNameRaw === "save_memory") {
          const memContent =
            typeof parsedArgs.content === "string" ? parsedArgs.content.trim().slice(0, 2000) : "";
          if (!memContent) {
            resultError = "Memory content is empty.";
          } else {
            const [memRow] = await db
              .insert(schema.memories)
              .values({ content: memContent, source: "agent", chatId })
              .returning();
            if (memRow) {
              hub.broadcastToWeb({
                type: "memory_saved",
                chatId,
                memoryId: memRow.id,
                content: memRow.content,
              });
              resultOk = true;
              resultData = { saved: true, id: memRow.id, content: memRow.content };
            } else {
              resultError = "Failed to save memory.";
            }
          }
        } else if (toolNameRaw === "list_emails") {
          const dir = typeof parsedArgs.direction === "string" ? parsedArgs.direction : "all";
          const toFilter =
            typeof parsedArgs.toAddress === "string" && parsedArgs.toAddress.trim()
              ? parsedArgs.toAddress.trim()
              : null;
          const lim = Math.min(Math.max(Number(parsedArgs.limit ?? 15), 1), 50);

          const conditions = [];
          if (dir === "inbound" || dir === "outbound") {
            conditions.push(eq(schema.emails.direction, dir));
          }
          if (toFilter) {
            conditions.push(ilike(schema.emails.toAddress, `%${toFilter}%`));
          }

          const rows =
            conditions.length > 0
              ? await db
                  .select()
                  .from(schema.emails)
                  .where(conditions.length === 1 ? conditions[0]! : and(...conditions))
                  .orderBy(desc(schema.emails.createdAt))
                  .limit(lim)
              : await db
                  .select()
                  .from(schema.emails)
                  .orderBy(desc(schema.emails.createdAt))
                  .limit(lim);
          resultOk = true;
          resultData = rows.map((e) => ({
            id: e.id,
            direction: e.direction,
            from: e.fromAddress,
            to: e.toAddress,
            subject: e.subject,
            preview: e.plainBody.slice(0, 200),
            createdAt: e.createdAt.toISOString(),
          }));
        } else if (toolNameRaw === "read_email") {
          const emailId = typeof parsedArgs.id === "string" ? parsedArgs.id.trim() : "";
          const [emailRow] = emailId
            ? await db.select().from(schema.emails).where(eq(schema.emails.id, emailId)).limit(1)
            : [];
          if (!emailRow) {
            resultError = `Email "${emailId}" not found.`;
          } else {
            resultOk = true;
            resultData = {
              id: emailRow.id,
              direction: emailRow.direction,
              from: emailRow.fromAddress,
              to: emailRow.toAddress,
              subject: emailRow.subject,
              plainBody: emailRow.plainBody,
              htmlBody: emailRow.htmlBody,
              createdAt: emailRow.createdAt.toISOString(),
            };
          }
        } else if (toolNameRaw === "delete_email") {
          const emailId = typeof parsedArgs.id === "string" ? parsedArgs.id.trim() : "";
          const deleteAll = Boolean(parsedArgs.deleteAll);
          const dir = parsedArgs.direction === "inbound" || parsedArgs.direction === "outbound" ? parsedArgs.direction : null;

          if (deleteAll) {
            if (dir) {
              await db.delete(schema.emails).where(eq(schema.emails.direction, dir));
            } else {
              await db.delete(schema.emails);
            }
            resultOk = true;
            resultData = { deletedAll: true, direction: dir ?? "all" };
          } else if (emailId) {
            const deleted = await db
              .delete(schema.emails)
              .where(eq(schema.emails.id, emailId))
              .returning({ id: schema.emails.id });
            if (deleted.length === 0) {
              resultError = `Email "${emailId}" not found.`;
            } else {
              resultOk = true;
              resultData = { deleted: true, id: emailId };
            }
          } else {
            resultError = "Provide either id or deleteAll: true.";
          }
        } else if (toolNameRaw === "send_email") {
          const attachmentIds = Array.isArray(parsedArgs.attachmentIds)
            ? parsedArgs.attachmentIds.filter((id): id is string => typeof id === "string")
            : [];
          const attachments = [];
          let attachError: string | null = null;
          for (const id of attachmentIds) {
            const file = await getLibraryFile(db, id);
            if (!file) {
              attachError = `Library file "${id}" was not found.`;
              break;
            }
            attachments.push({
              filename: file.name,
              content: file.content,
              contentType: file.mimeType,
            });
          }
          if (attachError) {
            resultError = attachError;
          } else {
            const sendRes = await sendOutboundEmail({
              config,
              db,
              to: String(parsedArgs.to ?? ""),
              subject: String(parsedArgs.subject ?? ""),
              body: String(parsedArgs.body ?? ""),
              from: typeof parsedArgs.from === "string" ? parsedArgs.from : undefined,
              html: Boolean(parsedArgs.html),
              attachments,
            });
            if (sendRes.ok) {
              resultOk = true;
              resultData = {
                sent: true,
                emailId: sendRes.email.id,
                to: sendRes.email.toAddress,
                subject: sendRes.email.subject,
                attachments: attachments.map((a) => a.filename),
              };
            } else {
              resultError = sendRes.error;
            }
          }
        } else if (toolNameRaw === "request_file") {
          const promptText =
            typeof parsedArgs.prompt === "string" && parsedArgs.prompt.trim()
              ? parsedArgs.prompt.trim()
              : "Please upload a file.";
          const accept = typeof parsedArgs.accept === "string" ? parsedArgs.accept : "*/*";
          const userRes = await hub.requestUserFile(chatId, runId ?? controlRunId, promptText, accept);
          if (userRes.skipped || (!userRes.file && !userRes.libraryFileId)) {
            resultOk = true;
            resultData = { skipped: true, message: "User skipped the file upload." };
          } else if (userRes.libraryFileId) {
            const existing = await getLibraryFile(db, userRes.libraryFileId);
            if (!existing) {
              resultError = `Selected library file "${userRes.libraryFileId}" was not found.`;
            } else {
              const isPdf = existing.mimeType === "application/pdf" || existing.name.toLowerCase().endsWith(".pdf");
              resultOk = true;
              resultData = {
                skipped: false,
                reusedFromLibrary: true,
                file: {
                  ...toLibraryFileDto(existing, true),
                  extractedText: existing.extractedText?.slice(0, 4000) ?? null,
                  ...(isPdf ? { pageCount: await getPdfPageCount(existing.content) } : {}),
                },
              };
            }
          } else if (userRes.file) {
            try {
              const saved = await saveLibraryFile({
                db,
                name: userRes.file.fileName,
                mimeType: userRes.file.mimeType,
                content: decodeBase64Payload(userRes.file.dataBase64),
                source: "user",
              });
              const isPdf = saved.mimeType === "application/pdf" || saved.name.toLowerCase().endsWith(".pdf");
              resultOk = true;
              resultData = {
                skipped: false,
                savedForFutureUse: true,
                file: {
                  ...toLibraryFileDto(saved, true),
                  extractedText: saved.extractedText?.slice(0, 4000) ?? null,
                  ...(isPdf ? { pageCount: await getPdfPageCount(saved.content) } : {}),
                },
              };
            } catch (err) {
              resultError = err instanceof Error ? err.message : "Failed to save uploaded file.";
            }
          }
        } else if (toolNameRaw === "list_files") {
          const rows = await db
            .select({
              id: schema.libraryFiles.id,
              name: schema.libraryFiles.name,
              mimeType: schema.libraryFiles.mimeType,
              sizeBytes: schema.libraryFiles.sizeBytes,
              extractedText: schema.libraryFiles.extractedText,
              source: schema.libraryFiles.source,
              createdAt: schema.libraryFiles.createdAt,
              updatedAt: schema.libraryFiles.updatedAt,
            })
            .from(schema.libraryFiles)
            .orderBy(desc(schema.libraryFiles.updatedAt))
            .limit(50);
          resultOk = true;
          resultData = rows.map((row) => toLibraryFileDto(row));
        } else if (toolNameRaw === "read_file") {
          const fileId = typeof parsedArgs.id === "string" ? parsedArgs.id.trim() : "";
          const file = fileId ? await getLibraryFile(db, fileId) : null;
          if (!file) {
            resultError = `Library file "${fileId}" was not found.`;
          } else {
            const isPdf = file.mimeType === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
            const [pageCount, formFields] = isPdf
              ? await Promise.all([getPdfPageCount(file.content), listPdfFormFields(file.content)])
              : [null, []];
            const excerpt = extractFileExcerpt(file.extractedText, {
              query: typeof parsedArgs.query === "string" ? parsedArgs.query : undefined,
              offset: typeof parsedArgs.offset === "number" ? parsedArgs.offset : undefined,
              limit: typeof parsedArgs.limit === "number" ? parsedArgs.limit : undefined,
            });
            resultOk = true;
            resultData = {
              ...toLibraryFileDto(file, false),
              extractedText: excerpt.excerpt,
              totalChars: excerpt.totalChars,
              offset: excerpt.offset,
              hasMore: excerpt.hasMore,
              ...(excerpt.matchedSnippets !== undefined ? { matchedSnippets: excerpt.matchedSnippets } : {}),
              ...(isPdf ? { pageCount, formFields } : {}),
            };
          }
        } else if (toolNameRaw === "create_pdf") {
          const name = ensurePdfName(String(parsedArgs.name ?? "document.pdf"));
          const title = String(parsedArgs.title ?? "Document");
          const paragraphs = Array.isArray(parsedArgs.paragraphs)
            ? parsedArgs.paragraphs.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
            : [];
          if (paragraphs.length === 0) {
            resultError = "create_pdf needs at least one paragraph.";
          } else {
            const buf = await createPdfBuffer(title, paragraphs);
            const saved = await saveLibraryFile({
              db,
              name,
              mimeType: "application/pdf",
              content: buf,
              source: "agent",
            });
            resultOk = true;
            resultData = {
              ...toLibraryFileDto(saved, true),
              pageCount: await getPdfPageCount(buf),
            };
          }
        } else if (toolNameRaw === "edit_pdf") {
          const fileId = typeof parsedArgs.id === "string" ? parsedArgs.id.trim() : "";
          const source = fileId ? await getLibraryFile(db, fileId) : null;
          if (!source) {
            resultError = `Library file "${fileId}" was not found.`;
          } else if (source.mimeType !== "application/pdf" && !source.name.toLowerCase().endsWith(".pdf")) {
            resultError = "edit_pdf only works on PDF files.";
          } else {
            const action = String(parsedArgs.action ?? "");
            try {
              let next: Buffer;
              let extraMeta: Record<string, unknown> = {};
              if (action === "append_page") {
                const paragraphs = Array.isArray(parsedArgs.paragraphs)
                  ? parsedArgs.paragraphs.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
                  : [];
                if (paragraphs.length === 0) throw new Error("append_page needs paragraphs.");
                next = await appendPdfPage(source.content, paragraphs);
              } else if (action === "stamp_text") {
                const text = typeof parsedArgs.text === "string" ? parsedArgs.text : "";
                if (!text) throw new Error("stamp_text needs text.");
                next = await stampPdfText({
                  existing: source.content,
                  text,
                  pageIndex: typeof parsedArgs.page === "number" ? parsedArgs.page : 0,
                  x: typeof parsedArgs.x === "number" ? parsedArgs.x : undefined,
                  y: typeof parsedArgs.y === "number" ? parsedArgs.y : undefined,
                  fontSize: typeof parsedArgs.fontSize === "number" ? parsedArgs.fontSize : undefined,
                });
              } else if (action === "merge") {
                const mergeIds = Array.isArray(parsedArgs.mergeIds)
                  ? parsedArgs.mergeIds.filter((id): id is string => typeof id === "string")
                  : [];
                const extras: Buffer[] = [];
                for (const id of mergeIds) {
                  const extra = await getLibraryFile(db, id);
                  if (!extra) throw new Error(`Merge file "${id}" was not found.`);
                  extras.push(extra.content);
                }
                next = await mergePdfBuffers([source.content, ...extras]);
              } else if (action === "extract_pages") {
                const pages = Array.isArray(parsedArgs.pages)
                  ? parsedArgs.pages.filter((p): p is number => typeof p === "number")
                  : [];
                next = await extractPdfPages(source.content, pages);
              } else if (action === "remove_pages") {
                const pages = Array.isArray(parsedArgs.pages)
                  ? parsedArgs.pages.filter((p): p is number => typeof p === "number")
                  : [];
                next = await removePdfPages(source.content, pages);
              } else if (action === "rotate_pages") {
                const pages = Array.isArray(parsedArgs.pages)
                  ? parsedArgs.pages.filter((p): p is number => typeof p === "number")
                  : undefined;
                const angle = typeof parsedArgs.angle === "number" ? parsedArgs.angle : 90;
                next = await rotatePdfPages(source.content, pages, angle);
              } else if (action === "fill_form") {
                const rawFields = parsedArgs.fields;
                if (!rawFields || typeof rawFields !== "object" || Array.isArray(rawFields)) {
                  throw new Error("fill_form needs a fields object mapping field names to values.");
                }
                const values: Record<string, string> = {};
                for (const [k, v] of Object.entries(rawFields as Record<string, unknown>)) {
                  values[k] = String(v ?? "");
                }
                const filled = await fillPdfForm(source.content, values, Boolean(parsedArgs.flatten));
                next = filled.buffer;
                extraMeta = { filled: filled.filled, missing: filled.missing };
              } else {
                throw new Error(
                  "Unknown edit_pdf action. Use append_page, stamp_text, merge, extract_pages, remove_pages, rotate_pages, or fill_form.",
                );
              }
              const saved = await saveLibraryFile({
                db,
                name: ensurePdfName(
                  typeof parsedArgs.outputName === "string"
                    ? parsedArgs.outputName
                    : `${source.name.replace(/\.pdf$/i, "")}-edited`,
                ),
                mimeType: "application/pdf",
                content: next,
                source: "agent",
              });
              resultOk = true;
              resultData = {
                ...toLibraryFileDto(saved, true),
                pageCount: await getPdfPageCount(next),
                ...extraMeta,
              };
            } catch (err) {
              resultError = err instanceof Error ? err.message : "PDF edit failed.";
            }
          }
        } else if (toolNameRaw === "request_image") {
          const promptText =
            typeof parsedArgs.prompt === "string" && parsedArgs.prompt.trim()
              ? parsedArgs.prompt.trim()
              : "Please upload an image (or click Skip to continue without one).";
          const accept = typeof parsedArgs.accept === "string" ? parsedArgs.accept : "image/*";

          const userRes = await hub.requestUserImage(
            chatId,
            runId ?? controlRunId,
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
          const libraryFileId =
            typeof toolArgsWithoutBrowser.libraryFileId === "string" ? toolArgsWithoutBrowser.libraryFileId : "";

          let payload: { fileName: string; mimeType: string; dataBase64: string } | null = null;
          if (libraryFileId) {
            const libFile = await getLibraryFile(db, libraryFileId);
            if (!libFile) {
              resultError = `Library file "${libraryFileId}" not found. Call list_files or request_file first.`;
            } else {
              payload = {
                fileName: libFile.name,
                mimeType: libFile.mimeType,
                dataBase64: libFile.content.toString("base64"),
              };
            }
          } else if (imageId) {
            const storedImg = availableImages.get(imageId);
            if (!storedImg) {
              resultError = `Image "${imageId}" not found. Call request_image first to ask the user for an image.`;
            } else {
              payload = storedImg;
            }
          } else {
            resultError = "upload_file requires either imageId or libraryFileId.";
          }

          if (payload) {
            if (!browserResolution || browserResolution.kind === "error") {
              resultError = browserResolution?.error ?? "No online browser available for upload_file.";
            } else if (browserResolution.kind !== "single") {
              resultError = "upload_file must target a single browser.";
            } else {
              displayArgs.fileName = payload.fileName;
              const toolRes = await hub.callBrowserTool(
                browserResolution.browser.id,
                "upload_file",
                {
                  ref: toolArgsWithoutBrowser.ref,
                  fileName: payload.fileName,
                  mimeType: payload.mimeType,
                  dataBase64: payload.dataBase64,
                  ...(toolArgsWithoutBrowser.tabId !== undefined ? { tabId: toolArgsWithoutBrowser.tabId } : {}),
                },
                runId ?? undefined,
              );
              resultOk = toolRes.ok;
              resultData = toolRes.data;
              resultError = toolRes.error;
            }
          }
        } else if (!parsedTool.success || !browserResolution) {
          resultError = `Tool "${toolNameRaw}" is not available.`;
        } else if (browserResolution.kind === "error") {
          resultError = browserResolution.error;
        } else if (browserResolution.kind === "all" && parsedTool.data === "list_tabs") {
          const allResults = await Promise.all(
            browserResolution.browsers.map(async (b) => {
              const res = await hub.callBrowserTool(b.id, "list_tabs", {}, runId ?? undefined);
              return {
                browserId: b.id,
                browserName: b.name,
                ok: res.ok,
                tabs: res.ok ? res.data : undefined,
                ...(res.error ? { error: res.error } : {}),
              };
            }),
          );
          resultOk = allResults.some((r) => r.ok);
          resultData = { browsers: allResults };
          if (!resultOk) {
            resultError = allResults.map((r) => `${r.browserName}: ${r.error ?? "failed"}`).join("; ");
          }
        } else if (browserResolution.kind === "single") {
          const extensionArgs =
            parsedTool.data === "read_page"
              ? Object.fromEntries(Object.entries(toolArgsWithoutBrowser).filter(([k]) => k !== "detail"))
              : toolArgsWithoutBrowser;
          const toolRes = await hub.callBrowserTool(
            browserResolution.browser.id,
            parsedTool.data as BrowserToolName,
            extensionArgs,
            runId ?? undefined,
          );
          resultOk = toolRes.ok;
          resultData = toolRes.data;
          resultError = toolRes.error;
          if (toolRes.screenshotBase64) {
            screenshotDataUrl = `data:image/png;base64,${toolRes.screenshotBase64}`;
          }
        } else {
          resultError = "Invalid browser resolution state.";
        }

        if (!resultOk && approved) {
          failureCountsBySig.set(callSignature, priorFailures + 1);
        } else if (resultOk) {
          failureCountsBySig.delete(callSignature);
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
              requiresApproval: needsApproval,
              approvalStatus,
              approvalReason: approvalReason ?? null,
              error: resultError ?? null,
            })
            .returning();

          if (stepRow) createdSteps.push(stepRow);
        }

        hub.broadcastToWeb({
          type: "step_event",
          chatId,
          runId: runId ?? controlRunId,
          stepId,
          stepIndex,
          toolName: toolNameRaw,
          args: displayArgs,
          status: resultOk ? "completed" : "failed",
          result: resultData,
          error: resultError,
          screenshotDataUrl,
          approvalStatus,
        });

        const modelResultData =
          resultOk && isMulti && isBrowserAction && targetBrowserInfo
            ? attachBrowserContextToResult(resultData, targetBrowserInfo)
            : resultData;

        let toolContent: string;
        if (!resultOk) {
          toolContent = JSON.stringify({ ok: false, error: resultError ?? "Tool execution failed" });
        } else if (screenshotDataUrl) {
          toolContent = JSON.stringify({
            ok: true,
            screenshotCaptured: true,
            ...(typeof modelResultData === "object" && modelResultData ? modelResultData : {}),
          });
        } else if (toolNameRaw === "read_page") {
          const detail = parsedArgs.detail === "full" ? "full" : "compact";
          toolContent = formatReadPageForModel(modelResultData, detail);
          const pageObj = (modelResultData && typeof modelResultData === "object"
            ? (modelResultData as { tabId?: number; url?: string; title?: string })
            : {}) as { tabId?: number; url?: string; title?: string };
          const targetKey = `${targetBrowserInfo?.id ?? browserId ?? "default"}:${pageObj.tabId ?? "active"}`;
          readPageMetaByToolCallId.set(tc.id, {
            key: targetKey,
            url: pageObj.url ?? "",
            title: pageObj.title ?? "",
          });
        } else {
          toolContent = truncateJsonOutput(modelResultData ?? { ok: true });
        }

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

    const estimatedCostUsd = estimateDeepSeekCostUsd({
      inputTokens: totalInputTokens,
      cacheHitTokens: totalCacheHitTokens,
      outputTokens: totalOutputTokens,
    });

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
