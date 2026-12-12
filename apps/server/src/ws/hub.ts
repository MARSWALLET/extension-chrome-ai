import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { FastifyInstance } from "fastify";
import { and, eq, gt, isNull } from "drizzle-orm";
import { WebSocket, WebSocketServer } from "ws";
import {
  ExtensionToServerMessageSchema,
  WebToServerMessageSchema,
  type BrowserToolName,
  type ServerToExtensionMessage,
  type ServerToWebMessage,
} from "@agent/shared";
import type { ServerConfig } from "../config.js";
import { schema, type Database } from "../db/index.js";
import { SESSION_COOKIE_NAME, verifySessionToken } from "../auth/session.js";

const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function hashSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function normalizePairingCode(code: string): string {
  return code.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
}

export function generatePairingCode(): string {
  const bytes = randomBytes(8);
  let raw = "";
  for (let i = 0; i < 8; i += 1) {
    raw += PAIRING_ALPHABET[bytes[i]! % PAIRING_ALPHABET.length];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

export function generateDeviceToken(): string {
  return randomBytes(32).toString("base64url");
}

function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      result[key] = decodeURIComponent(val);
    }
  }
  return result;
}

function sendJson(ws: WebSocket, payload: ServerToExtensionMessage | ServerToWebMessage) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

export interface BrowserToolCallResult {
  ok: boolean;
  data?: unknown;
  error?: string;
  screenshotBase64?: string;
}

export interface UploadedImagePayload {
  fileName: string;
  mimeType: string;
  dataBase64: string;
}

export interface UserImageResponse {
  skipped: boolean;
  image?: UploadedImagePayload;
}

export interface UserFileResponse {
  skipped: boolean;
  libraryFileId?: string;
  file?: {
    fileName: string;
    mimeType: string;
    dataBase64: string;
  };
}

interface PendingToolCall {
  browserId: string;
  resolve: (result: BrowserToolCallResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingImageRequest {
  chatId: string;
  resolve: (result: UserImageResponse) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingFileRequest {
  chatId: string;
  resolve: (result: UserFileResponse) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingUserAnswer {
  chatId: string;
  resolve: (result: { skipped: boolean; answer: string }) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PendingApproval {
  chatId: string;
  resolve: (approved: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ActiveRunControl {
  runId: string;
  controller: AbortController;
}

export class WsHub {
  private readonly extensions = new Map<string, { ws: WebSocket; name: string; lastDbTouch: number }>();
  private readonly pendingToolCalls = new Map<string, PendingToolCall>();
  private readonly pendingImageRequests = new Map<string, PendingImageRequest>();
  private readonly pendingFileRequests = new Map<string, PendingFileRequest>();
  private readonly pendingUserAnswers = new Map<string, PendingUserAnswer>();
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly activeRuns = new Map<string, ActiveRunControl>();
  private readonly webClients = new Set<WebSocket>();
  private readonly extensionWss = new WebSocketServer({ noServer: true });
  private readonly webWss = new WebSocketServer({ noServer: true });

  constructor(private readonly db: Database) {}

  registerActiveRun(chatId: string, runId: string, controller: AbortController): void {
    const prev = this.activeRuns.get(chatId);
    if (prev) {
      prev.controller.abort();
    }
    this.activeRuns.set(chatId, { runId, controller });
  }

  clearActiveRun(chatId: string, runId: string): void {
    const cur = this.activeRuns.get(chatId);
    if (cur && cur.runId === runId) {
      this.activeRuns.delete(chatId);
    }
  }

  stopChatRun(chatId: string): boolean {
    const cur = this.activeRuns.get(chatId);
    if (!cur) return false;
    cur.controller.abort();
    for (const [reqId, pending] of this.pendingImageRequests.entries()) {
      if (pending.chatId === chatId) {
        clearTimeout(pending.timer);
        this.pendingImageRequests.delete(reqId);
        pending.resolve({ skipped: true });
      }
    }
    for (const [reqId, pending] of this.pendingFileRequests.entries()) {
      if (pending.chatId === chatId) {
        clearTimeout(pending.timer);
        this.pendingFileRequests.delete(reqId);
        pending.resolve({ skipped: true });
      }
    }
    for (const [reqId, pending] of this.pendingUserAnswers.entries()) {
      if (pending.chatId === chatId) {
        clearTimeout(pending.timer);
        this.pendingUserAnswers.delete(reqId);
        pending.resolve({ skipped: true, answer: "" });
      }
    }
    for (const [reqId, pending] of this.pendingApprovals.entries()) {
      if (pending.chatId === chatId) {
        clearTimeout(pending.timer);
        this.pendingApprovals.delete(reqId);
        pending.resolve(false);
      }
    }
    for (const entry of this.extensions.values()) {
      sendJson(entry.ws, { type: "cancel_run", runId: cur.runId });
    }
    return true;
  }

  requestUserAnswer(
    chatId: string,
    runId: string,
    question: string,
    timeoutMs = 300_000,
  ): Promise<{ skipped: boolean; answer: string }> {
    const requestId = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingUserAnswers.delete(requestId);
        resolve({ skipped: true, answer: "" });
      }, timeoutMs);

      this.pendingUserAnswers.set(requestId, { chatId, resolve, timer });
      this.broadcastToWeb({
        type: "ask_user_required",
        chatId,
        runId,
        requestId,
        question,
      });
    });
  }

  resolveUserAnswer(requestId: string, result: { skipped: boolean; answer: string }): boolean {
    const pending = this.pendingUserAnswers.get(requestId);
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.pendingUserAnswers.delete(requestId);
    pending.resolve(result);
    return true;
  }

  requestApproval(
    chatId: string,
    runId: string,
    stepId: string,
    toolName: string,
    args: Record<string, unknown>,
    reason?: string,
    timeoutMs = 300_000,
  ): Promise<boolean> {
    const requestId = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingApprovals.delete(requestId);
        resolve(false);
      }, timeoutMs);

      this.pendingApprovals.set(requestId, { chatId, resolve, timer });
      this.broadcastToWeb({
        type: "approval_required",
        chatId,
        runId,
        requestId,
        stepId,
        toolName,
        args,
        reason,
      });
    });
  }

  resolveApproval(requestId: string, approved: boolean): boolean {
    const pending = this.pendingApprovals.get(requestId);
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.pendingApprovals.delete(requestId);
    pending.resolve(approved);
    return true;
  }

  requestUserImage(
    chatId: string,
    runId: string,
    prompt: string,
    accept = "image/*",
    timeoutMs = 300_000,
  ): Promise<UserImageResponse> {
    const requestId = randomUUID();
    return new Promise<UserImageResponse>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingImageRequests.delete(requestId);
        resolve({ skipped: true });
      }, timeoutMs);

      this.pendingImageRequests.set(requestId, { chatId, resolve, timer });
      this.broadcastToWeb({
        type: "image_upload_required",
        chatId,
        runId,
        requestId,
        prompt,
        accept,
      });
    });
  }

  resolveUserImage(requestId: string, response: UserImageResponse): boolean {
    const pending = this.pendingImageRequests.get(requestId);
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.pendingImageRequests.delete(requestId);
    pending.resolve(response);
    return true;
  }

  requestUserFile(
    chatId: string,
    runId: string,
    prompt: string,
    accept = "*/*",
    timeoutMs = 300_000,
  ): Promise<UserFileResponse> {
    const requestId = randomUUID();
    return new Promise<UserFileResponse>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingFileRequests.delete(requestId);
        resolve({ skipped: true });
      }, timeoutMs);

      this.pendingFileRequests.set(requestId, { chatId, resolve, timer });
      this.broadcastToWeb({
        type: "file_upload_required",
        chatId,
        runId,
        requestId,
        prompt,
        accept,
      });
    });
  }

  resolveUserFile(requestId: string, response: UserFileResponse): boolean {
    const pending = this.pendingFileRequests.get(requestId);
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.pendingFileRequests.delete(requestId);
    pending.resolve(response);
    return true;
  }

  isBrowserOnline(browserId: string): boolean {
    const entry = this.extensions.get(browserId);
    return Boolean(entry && entry.ws.readyState === WebSocket.OPEN);
  }

  getOnlineBrowsers(): Array<{ id: string; name: string }> {
    const list: Array<{ id: string; name: string }> = [];
    for (const [id, entry] of this.extensions.entries()) {
      if (entry.ws.readyState === WebSocket.OPEN) {
        list.push({ id, name: entry.name });
      }
    }
    return list;
  }

  callBrowserTool(
    browserId: string,
    tool: BrowserToolName,
    args: Record<string, unknown>,
    runId?: string,
    timeoutMs = 30_000,
  ): Promise<BrowserToolCallResult> {
    const entry = this.extensions.get(browserId);
    if (!entry || entry.ws.readyState !== WebSocket.OPEN) {
      return Promise.resolve({ ok: false, error: "Selected browser is offline." });
    }

    const requestId = randomUUID();
    return new Promise<BrowserToolCallResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingToolCalls.delete(requestId);
        resolve({ ok: false, error: `Browser tool "${tool}" timed out after ${timeoutMs}ms.` });
      }, timeoutMs);

      this.pendingToolCalls.set(requestId, { browserId, resolve, timer });
      sendJson(entry.ws, {
        type: "tool_call",
        requestId,
        runId,
        tool,
        args,
      });
    });
  }

  broadcastToWeb(message: ServerToWebMessage): void {
    const serialized = JSON.stringify(message);
    for (const client of this.webClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  }

  updateBrowserName(browserId: string, name: string): void {
    const entry = this.extensions.get(browserId);
    if (entry) {
      entry.name = name;
      this.broadcastToWeb({
        type: "browser_status",
        browserId,
        name,
        online: true,
        lastSeenAt: new Date().toISOString(),
      });
    }
  }

  disconnectBrowser(browserId: string, reason = "Revoked"): void {
    const entry = this.extensions.get(browserId);
    if (!entry) return;
    this.extensions.delete(browserId);
    sendJson(entry.ws, {
      type: "auth_error",
      error: reason,
      revoked: true,
    });
    entry.ws.close(4003, reason);
    this.broadcastToWeb({
      type: "browser_status",
      browserId,
      name: entry.name,
      online: false,
      lastSeenAt: new Date().toISOString(),
    });
  }

  attach(app: FastifyInstance, config: ServerConfig): void {
    this.extensionWss.on("connection", (ws) => {
      this.handleExtensionConnection(ws, app);
    });

    this.webWss.on("connection", (ws) => {
      this.handleWebConnection(ws);
    });

    app.server.on("upgrade", (req: IncomingMessage, socket, head) => {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;

      if (pathname === "/ws/extension") {
        this.extensionWss.handleUpgrade(req, socket, head, (ws) => {
          this.extensionWss.emit("connection", ws, req);
        });
        return;
      }

      if (pathname === "/ws/web") {
        const cookies = parseCookies(req.headers.cookie);
        const token = cookies[SESSION_COOKIE_NAME];
        if (!verifySessionToken(token, config.SESSION_SECRET)) {
          socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }
        this.webWss.handleUpgrade(req, socket, head, (ws) => {
          this.webWss.emit("connection", ws, req);
        });
        return;
      }

      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
    });

    app.addHook("onClose", async () => {
      for (const entry of this.extensions.values()) {
        entry.ws.close(1001, "Server shutting down");
      }
      this.extensions.clear();
      for (const client of this.webClients) {
        client.close(1001, "Server shutting down");
      }
      this.webClients.clear();
      this.extensionWss.close();
      this.webWss.close();
    });
  }

  private handleWebConnection(ws: WebSocket): void {
    this.webClients.add(ws);

    ws.on("message", (raw) => {
      try {
        const parsed = WebToServerMessageSchema.safeParse(JSON.parse(raw.toString("utf8")));
        if (!parsed.success) return;
        if (parsed.data.type === "ping") {
          sendJson(ws, { type: "pong", ts: parsed.data.ts });
        }
      } catch {
        // Ignore malformed frames
      }
    });

    ws.on("close", () => {
      this.webClients.delete(ws);
    });
  }

  private handleExtensionConnection(ws: WebSocket, app: FastifyInstance): void {
    let authedBrowserId: string | null = null;
    let authedBrowserName: string | null = null;

    const registerActive = (browserId: string, browserName: string) => {
      const existing = this.extensions.get(browserId);
      if (existing && existing.ws !== ws) {
        existing.ws.close(4000, "Replaced by new connection");
      }
      authedBrowserId = browserId;
      authedBrowserName = browserName;
      this.extensions.set(browserId, {
        ws,
        name: browserName,
        lastDbTouch: Date.now(),
      });
      this.broadcastToWeb({
        type: "browser_status",
        browserId,
        name: browserName,
        online: true,
        lastSeenAt: new Date().toISOString(),
      });
    };

    ws.on("message", async (raw) => {
      let json: unknown;
      try {
        json = JSON.parse(raw.toString("utf8"));
      } catch {
        return;
      }

      const parsed = ExtensionToServerMessageSchema.safeParse(json);
      if (!parsed.success) {
        return;
      }

      const msg = parsed.data;

      try {
        if (msg.type === "pair") {
          const normalized = normalizePairingCode(msg.code);
          const codeHash = hashSecret(normalized);
          const now = new Date();

          const [codeRow] = await this.db
            .select()
            .from(schema.pairingCodes)
            .where(
              and(
                eq(schema.pairingCodes.codeHash, codeHash),
                isNull(schema.pairingCodes.usedAt),
                gt(schema.pairingCodes.expiresAt, now),
              ),
            )
            .limit(1);

          if (!codeRow) {
            sendJson(ws, { type: "pair_error", error: "Invalid or expired pairing code." });
            return;
          }

          await this.db
            .update(schema.pairingCodes)
            .set({ usedAt: now })
            .where(eq(schema.pairingCodes.id, codeRow.id));

          const baseName = msg.browserName.trim() || "My Chrome";
          const activeBrowsers = await this.db
            .select({ name: schema.browsers.name })
            .from(schema.browsers)
            .where(isNull(schema.browsers.revokedAt));
          const usedNames = new Set(activeBrowsers.map((b) => b.name.trim().toLowerCase()));
          let uniqueName = baseName;
          if (usedNames.has(uniqueName.toLowerCase())) {
            let suffix = 2;
            while (usedNames.has(`${baseName} (${suffix})`.toLowerCase())) {
              suffix += 1;
            }
            uniqueName = `${baseName} (${suffix})`;
          }

          const deviceToken = generateDeviceToken();
          const tokenHash = hashSecret(deviceToken);

          const [browser] = await this.db
            .insert(schema.browsers)
            .values({
              name: uniqueName,
              tokenHash,
              lastSeenAt: now,
            })
            .returning();

          if (!browser) {
            sendJson(ws, { type: "pair_error", error: "Failed to register browser." });
            return;
          }

          registerActive(browser.id, browser.name);
          sendJson(ws, {
            type: "pair_ok",
            browserId: browser.id,
            browserName: browser.name,
            deviceToken,
          });
          return;
        }

        if (msg.type === "auth") {
          const tokenHash = hashSecret(msg.deviceToken);
          const [browser] = await this.db
            .select()
            .from(schema.browsers)
            .where(eq(schema.browsers.tokenHash, tokenHash))
            .limit(1);

          if (!browser) {
            sendJson(ws, { type: "auth_error", error: "Unknown device token." });
            ws.close(4001, "Unknown device token");
            return;
          }

          if (browser.revokedAt) {
            sendJson(ws, { type: "auth_error", error: "Browser access has been revoked.", revoked: true });
            ws.close(4003, "Revoked");
            return;
          }

          const now = new Date();
          // DB name is authoritative so renames in Settings persist across reconnects.
          const nextName = browser.name.trim() || msg.browserName?.trim() || "My Chrome";

          await this.db
            .update(schema.browsers)
            .set({
              lastSeenAt: now,
            })
            .where(eq(schema.browsers.id, browser.id));

          registerActive(browser.id, nextName);
          sendJson(ws, {
            type: "auth_ok",
            browserId: browser.id,
            browserName: nextName,
          });
          return;
        }

        if (msg.type === "tool_result") {
          const pending = this.pendingToolCalls.get(msg.requestId);
          if (pending) {
            clearTimeout(pending.timer);
            this.pendingToolCalls.delete(msg.requestId);
            pending.resolve({
              ok: msg.ok,
              data: msg.data,
              error: msg.error,
              screenshotBase64: msg.screenshotBase64,
            });
          }
          return;
        }

        if (msg.type === "ping") {
          sendJson(ws, { type: "pong", ts: msg.ts });
          if (authedBrowserId) {
            const entry = this.extensions.get(authedBrowserId);
            const nowMs = Date.now();
            if (entry && nowMs - entry.lastDbTouch > 30_000) {
              entry.lastDbTouch = nowMs;
              await this.db
                .update(schema.browsers)
                .set({ lastSeenAt: new Date(nowMs) })
                .where(eq(schema.browsers.id, authedBrowserId));
            }
          }
        }
      } catch (err) {
        app.log.error({ err }, "Error handling extension WebSocket message");
      }
    });

    ws.on("close", () => {
      if (!authedBrowserId) return;
      const current = this.extensions.get(authedBrowserId);
      if (current && current.ws === ws) {
        this.extensions.delete(authedBrowserId);
        for (const [reqId, pending] of this.pendingToolCalls.entries()) {
          if (pending.browserId === authedBrowserId) {
            clearTimeout(pending.timer);
            this.pendingToolCalls.delete(reqId);
            pending.resolve({ ok: false, error: "Browser disconnected during tool call." });
          }
        }
        const now = new Date();
        void this.db
          .update(schema.browsers)
          .set({ lastSeenAt: now })
          .where(eq(schema.browsers.id, authedBrowserId))
          .catch(() => {});
        this.broadcastToWeb({
          type: "browser_status",
          browserId: authedBrowserId,
          name: authedBrowserName ?? current.name,
          online: false,
          lastSeenAt: now.toISOString(),
        });
      }
    });
  }
}
