import {
  ServerToExtensionMessageSchema,
  type ExtensionToServerMessage,
  type ServerToExtensionMessage,
} from "@agent/shared";

export type ConnectionStatus = "unpaired" | "connecting" | "connected" | "disconnected";

export interface StoredState {
  serverWsUrl: string;
  deviceToken: string | null;
  browserId: string | null;
  browserName: string;
  status: ConnectionStatus;
  lastError: string | null;
}

const DEFAULT_WS_URL =
  (import.meta.env.VITE_SERVER_WS_URL as string | undefined)?.trim() ||
  "wss://backendextension.marspanel.app/ws/extension";

const KEEPALIVE_ALARM = "pba_ws_keepalive";

let socket: WebSocket | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectDelayMs = 2000;
let pendingPairResolver: ((res: { ok: boolean; error?: string }) => void) | null = null;

async function getState(): Promise<StoredState> {
  const stored = await browser.storage.local.get([
    "serverWsUrl",
    "deviceToken",
    "browserId",
    "browserName",
    "status",
    "lastError",
  ]);
  return {
    serverWsUrl: (stored.serverWsUrl as string | undefined) || DEFAULT_WS_URL,
    deviceToken: (stored.deviceToken as string | null | undefined) ?? null,
    browserId: (stored.browserId as string | null | undefined) ?? null,
    browserName: (stored.browserName as string | undefined) || "My Chrome",
    status: (stored.status as ConnectionStatus | undefined) || "unpaired",
    lastError: (stored.lastError as string | null | undefined) ?? null,
  };
}

async function patchState(patch: Partial<StoredState>): Promise<StoredState> {
  const next = { ...(await getState()), ...patch };
  await browser.storage.local.set(next);
  browser.runtime.sendMessage({ type: "state_changed", state: next }).catch(() => {});
  return next;
}

function sendMsg(ws: WebSocket, msg: ExtensionToServerMessage) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function stopTimers() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function closeSocket() {
  stopTimers();
  if (socket) {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close();
    } catch {
      // ignore
    }
    socket = null;
  }
}

async function resolveTargetTabId(tabId?: unknown): Promise<number> {
  if (typeof tabId === "number" && Number.isInteger(tabId) && tabId > 0) {
    return tabId;
  }
  const [active] = await browser.tabs.query({ active: true, currentWindow: true });
  if (active?.id) return active.id;
  const [anyTab] = await browser.tabs.query({});
  if (anyTab?.id) return anyTab.id;
  throw new Error("No open browser tab found.");
}

async function handleToolCall(
  ws: WebSocket,
  msg: Extract<ServerToExtensionMessage, { type: "tool_call" }>,
) {
  try {
    switch (msg.tool) {
      case "list_tabs": {
        const tabs = await browser.tabs.query({});
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: true,
          data: tabs.map((t) => ({
            id: t.id,
            title: t.title,
            url: t.url,
            active: t.active,
            windowId: t.windowId,
          })),
        });
        return;
      }
      case "open_tab": {
        const url = typeof msg.args.url === "string" ? msg.args.url : undefined;
        const tab = await browser.tabs.create({ url });
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: true,
          data: { tabId: tab.id, url: tab.url },
        });
        return;
      }
      case "switch_tab": {
        const tabId = Number(msg.args.tabId);
        const tab = await browser.tabs.update(tabId, { active: true });
        if (tab?.windowId) {
          await browser.windows.update(tab.windowId, { focused: true });
        }
        sendMsg(ws, { type: "tool_result", requestId: msg.requestId, ok: true, data: { tabId } });
        return;
      }
      case "close_tab": {
        const tabId = Number(msg.args.tabId);
        await browser.tabs.remove(tabId);
        sendMsg(ws, { type: "tool_result", requestId: msg.requestId, ok: true, data: { tabId } });
        return;
      }
      case "navigate": {
        const url = String(msg.args.url ?? "");
        const tabId = typeof msg.args.tabId === "number" ? msg.args.tabId : undefined;
        let targetTabId = tabId;
        if (!targetTabId) {
          const [active] = await browser.tabs.query({ active: true, currentWindow: true });
          targetTabId = active?.id;
        }
        if (targetTabId) {
          const updated = await browser.tabs.update(targetTabId, { url });
          sendMsg(ws, {
            type: "tool_result",
            requestId: msg.requestId,
            ok: true,
            data: { tabId: updated?.id, url },
          });
        } else {
          const created = await browser.tabs.create({ url });
          sendMsg(ws, {
            type: "tool_result",
            requestId: msg.requestId,
            ok: true,
            data: { tabId: created.id, url },
          });
        }
        return;
      }
      case "screenshot": {
        const dataUrl = await browser.tabs.captureVisibleTab({ format: "png" });
        const base64 = dataUrl.replace(/^data:image\/\w+;base64,/, "");
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: true,
          screenshotBase64: base64,
        });
        return;
      }
      case "read_page": {
        const targetTabId = await resolveTargetTabId(msg.args.tabId);
        const [execRes] = await browser.scripting.executeScript({
          target: { tabId: targetTabId },
          func: () => {
            const interactiveSelector =
              'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="textbox"], [contenteditable="true"]';
            const nodes = Array.from(document.querySelectorAll<HTMLElement>(interactiveSelector));
            const elements: Array<Record<string, unknown>> = [];
            let idx = 0;

            for (const el of nodes) {
              const rect = el.getBoundingClientRect();
              if (rect.width <= 0 || rect.height <= 0) continue;
              const style = window.getComputedStyle(el);
              if (style.visibility === "hidden" || style.display === "none") continue;

              idx += 1;
              if (idx > 120) break;
              const ref = `e${idx}`;
              el.setAttribute("data-pba-ref", ref);

              const inputEl = el as HTMLInputElement;
              const tag = el.tagName.toLowerCase();
              const type = inputEl.type || undefined;
              const isSensitive = type === "password";

              elements.push({
                ref,
                tag,
                role: el.getAttribute("role") || undefined,
                type,
                text: (el.innerText || el.textContent || "").trim().slice(0, 120),
                label: el.getAttribute("aria-label") || undefined,
                placeholder: inputEl.placeholder || undefined,
                value: isSensitive ? undefined : (inputEl.value ? String(inputEl.value).slice(0, 120) : undefined),
                href: (el as HTMLAnchorElement).href || undefined,
                disabled: Boolean((el as HTMLButtonElement).disabled),
                isSensitive,
              });
            }

            const textContent = (document.body?.innerText || "").replace(/\s+\n/g, "\n").trim().slice(0, 8000);
            return {
              url: window.location.href,
              title: document.title,
              textContent,
              elements,
            };
          },
        });
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: true,
          data: { tabId: targetTabId, ...(execRes?.result as Record<string, unknown>) },
        });
        return;
      }
      case "click": {
        const targetTabId = await resolveTargetTabId(msg.args.tabId);
        const ref = String(msg.args.ref ?? "");
        const doubleClick = Boolean(msg.args.doubleClick);
        const [execRes] = await browser.scripting.executeScript({
          target: { tabId: targetTabId },
          args: [ref, doubleClick],
          func: (elRef: string, dbl: boolean) => {
            const el = document.querySelector<HTMLElement>(`[data-pba-ref="${CSS.escape(elRef)}"]`);
            if (!el) return { ok: false, error: `Element "${elRef}" not found. Call read_page first.` };
            el.scrollIntoView({ behavior: "instant", block: "center" });
            el.focus();
            el.click();
            if (dbl) {
              el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
            }
            return { ok: true, ref: elRef, tag: el.tagName.toLowerCase() };
          },
        });
        const res = execRes?.result as { ok: boolean; error?: string } | undefined;
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: Boolean(res?.ok),
          data: res,
          error: res?.error,
        });
        return;
      }
      case "type_text": {
        const targetTabId = await resolveTargetTabId(msg.args.tabId);
        const ref = String(msg.args.ref ?? "");
        const text = String(msg.args.text ?? "");
        const clearFirst = msg.args.clearFirst !== false;
        const submit = Boolean(msg.args.submit);
        const [execRes] = await browser.scripting.executeScript({
          target: { tabId: targetTabId },
          args: [ref, text, clearFirst, submit],
          func: (elRef: string, value: string, clear: boolean, shouldSubmit: boolean) => {
            const el = document.querySelector<HTMLElement>(`[data-pba-ref="${CSS.escape(elRef)}"]`);
            if (!el) return { ok: false, error: `Element "${elRef}" not found. Call read_page first.` };
            el.scrollIntoView({ behavior: "instant", block: "center" });
            el.focus();

            if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
              const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
              const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
              const nextVal = clear ? value : `${el.value}${value}`;
              if (setter) {
                setter.call(el, nextVal);
              } else {
                el.value = nextVal;
              }
              el.dispatchEvent(new Event("input", { bubbles: true }));
              el.dispatchEvent(new Event("change", { bubbles: true }));
            } else if (el.isContentEditable) {
              el.textContent = clear ? value : `${el.textContent ?? ""}${value}`;
              el.dispatchEvent(new Event("input", { bubbles: true }));
            } else {
              return { ok: false, error: `Element "${elRef}" is not editable.` };
            }

            if (shouldSubmit) {
              el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
              el.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", bubbles: true }));
              const form = el.closest("form");
              if (form) form.requestSubmit();
            }

            return { ok: true, ref: elRef };
          },
        });
        const res = execRes?.result as { ok: boolean; error?: string } | undefined;
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: Boolean(res?.ok),
          data: res,
          error: res?.error,
        });
        return;
      }
      case "press_key": {
        const targetTabId = await resolveTargetTabId(msg.args.tabId);
        const key = String(msg.args.key ?? "Enter");
        await browser.scripting.executeScript({
          target: { tabId: targetTabId },
          args: [key],
          func: (k: string) => {
            const target = document.activeElement || document.body;
            target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
            target.dispatchEvent(new KeyboardEvent("keyup", { key: k, bubbles: true }));
          },
        });
        sendMsg(ws, { type: "tool_result", requestId: msg.requestId, ok: true, data: { key } });
        return;
      }
      case "select_option": {
        const targetTabId = await resolveTargetTabId(msg.args.tabId);
        const ref = String(msg.args.ref ?? "");
        const value = String(msg.args.value ?? "");
        const [execRes] = await browser.scripting.executeScript({
          target: { tabId: targetTabId },
          args: [ref, value],
          func: (elRef: string, val: string) => {
            const el = document.querySelector<HTMLSelectElement>(`[data-pba-ref="${CSS.escape(elRef)}"]`);
            if (!el || el.tagName.toLowerCase() !== "select") {
              return { ok: false, error: `Select element "${elRef}" not found.` };
            }
            const opt = Array.from(el.options).find((o) => o.value === val || o.text.trim() === val);
            if (!opt) return { ok: false, error: `Option "${val}" not found.` };
            el.value = opt.value;
            el.dispatchEvent(new Event("change", { bubbles: true }));
            return { ok: true, value: opt.value };
          },
        });
        const res = execRes?.result as { ok: boolean; error?: string } | undefined;
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: Boolean(res?.ok),
          data: res,
          error: res?.error,
        });
        return;
      }
      case "scroll": {
        const targetTabId = await resolveTargetTabId(msg.args.tabId);
        const direction = String(msg.args.direction ?? "down");
        const amount = Number(msg.args.amount ?? 500);
        await browser.scripting.executeScript({
          target: { tabId: targetTabId },
          args: [direction, amount],
          func: (dir: string, px: number) => {
            const dx = dir === "left" ? -px : dir === "right" ? px : 0;
            const dy = dir === "up" ? -px : dir === "down" ? px : 0;
            window.scrollBy({ left: dx, top: dy, behavior: "smooth" });
          },
        });
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: true,
          data: { direction, amount },
        });
        return;
      }
      case "wait_for": {
        const ms = Math.min(Math.max(Number(msg.args.ms ?? 1500), 100), 10_000);
        await new Promise((resolve) => setTimeout(resolve, ms));
        sendMsg(ws, { type: "tool_result", requestId: msg.requestId, ok: true, data: { waitedMs: ms } });
        return;
      }
      default: {
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: false,
          error: `Unsupported tool "${msg.tool}".`,
        });
      }
    }
  } catch (err) {
    sendMsg(ws, {
      type: "tool_result",
      requestId: msg.requestId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function scheduleReconnect() {
  const state = await getState();
  if (!state.deviceToken) return;
  if (reconnectTimer) return;

  const delay = reconnectDelayMs;
  reconnectDelayMs = Math.min(reconnectDelayMs * 2, 30_000);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectExisting();
  }, delay);
}

async function connectExisting() {
  const state = await getState();
  if (!state.deviceToken) {
    await patchState({ status: "unpaired" });
    return;
  }

  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }

  closeSocket();
  await patchState({ status: "connecting", lastError: null });

  let ws: WebSocket;
  try {
    ws = new WebSocket(state.serverWsUrl);
  } catch (err) {
    await patchState({
      status: "disconnected",
      lastError: err instanceof Error ? err.message : "Invalid WebSocket URL",
    });
    return;
  }

  socket = ws;

  ws.onopen = () => {
    sendMsg(ws, {
      type: "auth",
      deviceToken: state.deviceToken!,
      browserName: state.browserName,
    });
    pingTimer = setInterval(() => {
      sendMsg(ws, { type: "ping", ts: Date.now() });
    }, 20_000);
  };

  ws.onmessage = async (event) => {
    let raw: unknown;
    try {
      raw = JSON.parse(String(event.data));
    } catch {
      return;
    }
    const parsed = ServerToExtensionMessageSchema.safeParse(raw);
    if (!parsed.success) return;
    const msg = parsed.data;

    if (msg.type === "auth_ok") {
      reconnectDelayMs = 2000;
      await patchState({
        status: "connected",
        browserId: msg.browserId,
        browserName: msg.browserName,
        lastError: null,
      });
      return;
    }

    if (msg.type === "auth_error") {
      if (msg.revoked) {
        closeSocket();
        await patchState({
          deviceToken: null,
          browserId: null,
          status: "unpaired",
          lastError: msg.error || "Browser access was revoked.",
        });
      } else {
        await patchState({ status: "disconnected", lastError: msg.error });
      }
      return;
    }

    if (msg.type === "tool_call") {
      void handleToolCall(ws, msg);
    }
  };

  ws.onclose = async () => {
    if (socket === ws) {
      stopTimers();
      socket = null;
      const cur = await getState();
      if (cur.deviceToken) {
        await patchState({ status: "disconnected" });
        void scheduleReconnect();
      }
    }
  };

  ws.onerror = () => {
    ws.close();
  };
}

async function pairBrowser(
  code: string,
  browserName: string,
  serverWsUrl: string,
): Promise<{ ok: boolean; error?: string }> {
  closeSocket();
  const cleanUrl = serverWsUrl.trim() || DEFAULT_WS_URL;
  const cleanName = browserName.trim() || "My Chrome";

  await patchState({
    serverWsUrl: cleanUrl,
    browserName: cleanName,
    status: "connecting",
    lastError: null,
  });

  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: { ok: boolean; error?: string }) => {
      if (settled) return;
      settled = true;
      pendingPairResolver = null;
      resolve(res);
    };
    pendingPairResolver = finish;

    let ws: WebSocket;
    try {
      ws = new WebSocket(cleanUrl);
    } catch (err) {
      const error = err instanceof Error ? err.message : "Invalid WebSocket URL";
      void patchState({ status: "unpaired", lastError: error });
      finish({ ok: false, error });
      return;
    }

    socket = ws;

    const timeout = setTimeout(() => {
      if (!settled) {
        closeSocket();
        const error = "Connection timed out. Check your server URL.";
        void patchState({ status: "unpaired", lastError: error });
        finish({ ok: false, error });
      }
    }, 10_000);

    ws.onopen = () => {
      sendMsg(ws, {
        type: "pair",
        code: code.trim(),
        browserName: cleanName,
      });
    };

    ws.onmessage = async (event) => {
      let raw: unknown;
      try {
        raw = JSON.parse(String(event.data));
      } catch {
        return;
      }
      const parsed = ServerToExtensionMessageSchema.safeParse(raw);
      if (!parsed.success) return;
      const msg = parsed.data;

      if (msg.type === "pair_ok") {
        clearTimeout(timeout);
        reconnectDelayMs = 2000;
        await patchState({
          deviceToken: msg.deviceToken,
          browserId: msg.browserId,
          browserName: msg.browserName,
          status: "connected",
          lastError: null,
        });
        pingTimer = setInterval(() => {
          sendMsg(ws, { type: "ping", ts: Date.now() });
        }, 20_000);
        finish({ ok: true });
        return;
      }

      if (msg.type === "pair_error") {
        clearTimeout(timeout);
        closeSocket();
        await patchState({ status: "unpaired", lastError: msg.error });
        finish({ ok: false, error: msg.error });
        return;
      }

      if (msg.type === "tool_call") {
        void handleToolCall(ws, msg);
      }
    };

    ws.onclose = async () => {
      clearTimeout(timeout);
      if (!settled) {
        const error = "Could not connect to server.";
        await patchState({ status: "unpaired", lastError: error });
        finish({ ok: false, error });
        return;
      }
      if (socket === ws) {
        stopTimers();
        socket = null;
        const cur = await getState();
        if (cur.deviceToken) {
          await patchState({ status: "disconnected" });
          void scheduleReconnect();
        }
      }
    };

    ws.onerror = () => {
      ws.close();
    };
  });
}

export default defineBackground(() => {
  browser.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === KEEPALIVE_ALARM) {
      void connectExisting();
    }
  });

  browser.runtime.onStartup.addListener(() => {
    void connectExisting();
  });

  browser.runtime.onInstalled.addListener(() => {
    void connectExisting();
  });

  browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    (async () => {
      if (message?.type === "get_state") {
        sendResponse(await getState());
        return;
      }

      if (message?.type === "pair") {
        const res = await pairBrowser(
          String(message.code ?? ""),
          String(message.browserName ?? "My Chrome"),
          String(message.serverWsUrl ?? DEFAULT_WS_URL),
        );
        sendResponse({ ...res, state: await getState() });
        return;
      }

      if (message?.type === "unpair") {
        if (pendingPairResolver) {
          pendingPairResolver({ ok: false, error: "Cancelled" });
        }
        closeSocket();
        const next = await patchState({
          deviceToken: null,
          browserId: null,
          status: "unpaired",
          lastError: null,
        });
        sendResponse({ ok: true, state: next });
        return;
      }

      if (message?.type === "reconnect") {
        if (typeof message.serverWsUrl === "string" && message.serverWsUrl.trim()) {
          await patchState({ serverWsUrl: message.serverWsUrl.trim() });
        }
        closeSocket();
        reconnectDelayMs = 2000;
        await connectExisting();
        sendResponse({ ok: true, state: await getState() });
      }
    })();
    return true;
  });

  void connectExisting();
});
