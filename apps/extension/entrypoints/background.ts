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

async function resolveTargetTab(tabId?: unknown) {
  if (typeof tabId === "number" && Number.isInteger(tabId) && tabId > 0) {
    const tab = await browser.tabs.get(tabId);
    if (tab?.id) return tab;
  }
  const [active] = await browser.tabs.query({ active: true, currentWindow: true });
  if (active?.id) return active;
  const [anyActive] = await browser.tabs.query({ active: true });
  if (anyActive?.id) return anyActive;
  const [anyTab] = await browser.tabs.query({});
  if (anyTab?.id) return anyTab;
  throw new Error("No open browser tab found.");
}

function assertScriptableUrl(url: string | undefined): void {
  if (!url) return;
  const lower = url.toLowerCase();
  if (
    lower.startsWith("chrome://") ||
    lower.startsWith("edge://") ||
    lower.startsWith("about:") ||
    lower.startsWith("chrome-extension://") ||
    lower.startsWith("https://chromewebstore.google.com") ||
    lower.startsWith("https://chrome.google.com/webstore")
  ) {
    throw new Error(
      `Cannot read or interact with restricted browser page (${url}). Use open_tab, navigate, or switch_tab to go to a regular http(s) webpage first.`,
    );
  }
}

function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

async function waitForTabComplete(tabId: number, timeoutMs = 10_000): Promise<void> {
  try {
    const current = await browser.tabs.get(tabId);
    if (current.status === "complete") return;
  } catch {
    return;
  }

  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      browser.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    };
    const onUpdated = (updatedTabId: number, changeInfo: { status?: string }) => {
      if (updatedTabId === tabId && changeInfo.status === "complete") {
        finish();
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    browser.tabs.onUpdated.addListener(onUpdated);
  });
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
            status: t.status,
          })),
        });
        return;
      }
      case "open_tab": {
        const rawUrl = typeof msg.args.url === "string" && msg.args.url.trim() ? msg.args.url : undefined;
        const url = rawUrl ? normalizeUrl(rawUrl) : undefined;
        const tab = await browser.tabs.create({ url, active: true });
        if (tab.id && url) {
          await waitForTabComplete(tab.id, 10_000);
        }
        const finalTab = tab.id ? await browser.tabs.get(tab.id).catch(() => tab) : tab;
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: true,
          data: { tabId: finalTab.id, url: finalTab.url, title: finalTab.title },
        });
        return;
      }
      case "switch_tab": {
        const tabId = Number(msg.args.tabId);
        const tab = await browser.tabs.update(tabId, { active: true });
        if (tab?.windowId) {
          await browser.windows.update(tab.windowId, { focused: true });
        }
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: true,
          data: { tabId: tab?.id ?? tabId, url: tab?.url, title: tab?.title },
        });
        return;
      }
      case "close_tab": {
        const tabId = Number(msg.args.tabId);
        await browser.tabs.remove(tabId);
        sendMsg(ws, { type: "tool_result", requestId: msg.requestId, ok: true, data: { tabId } });
        return;
      }
      case "navigate": {
        const url = normalizeUrl(String(msg.args.url ?? ""));
        const tabId = typeof msg.args.tabId === "number" ? msg.args.tabId : undefined;
        let targetTabId = tabId;
        if (!targetTabId) {
          const [active] = await browser.tabs.query({ active: true, currentWindow: true });
          targetTabId = active?.id;
        }
        if (targetTabId) {
          await browser.tabs.update(targetTabId, { url, active: true });
          await waitForTabComplete(targetTabId, 10_000);
          const finalTab = await browser.tabs.get(targetTabId).catch(() => null);
          sendMsg(ws, {
            type: "tool_result",
            requestId: msg.requestId,
            ok: true,
            data: { tabId: targetTabId, url: finalTab?.url ?? url, title: finalTab?.title ?? "" },
          });
        } else {
          const created = await browser.tabs.create({ url, active: true });
          if (created.id) await waitForTabComplete(created.id, 10_000);
          const finalTab = created.id ? await browser.tabs.get(created.id).catch(() => created) : created;
          sendMsg(ws, {
            type: "tool_result",
            requestId: msg.requestId,
            ok: true,
            data: { tabId: finalTab.id, url: finalTab.url ?? url, title: finalTab.title ?? "" },
          });
        }
        return;
      }
      case "screenshot": {
        const tab = await resolveTargetTab(msg.args.tabId);
        if (tab.id && !tab.active) {
          await browser.tabs.update(tab.id, { active: true });
          await new Promise((r) => setTimeout(r, 150));
        }
        if (tab.windowId) {
          await browser.windows.update(tab.windowId, { focused: true }).catch(() => {});
        }
        const dataUrl = tab.windowId
          ? await browser.tabs.captureVisibleTab(tab.windowId, { format: "png" })
          : await browser.tabs.captureVisibleTab({ format: "png" });
        const base64 = dataUrl.replace(/^data:image\/\w+;base64,/, "");
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: true,
          data: { tabId: tab.id, url: tab.url, title: tab.title },
          screenshotBase64: base64,
        });
        return;
      }
      case "read_page": {
        const tab = await resolveTargetTab(msg.args.tabId);
        assertScriptableUrl(tab.url);
        const targetTabId = tab.id!;
        const includeIframes = msg.args.includeIframes !== false;

        const results = await browser.scripting.executeScript({
          target: { tabId: targetTabId, allFrames: includeIframes },
          func: () => {
            const interactiveSelector =
              'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="textbox"], [role="menuitem"], [role="tab"], [contenteditable="true"], [onclick]';

            const collected: HTMLElement[] = [];
            const visitRoot = (root: Document | ShadowRoot) => {
              for (const el of Array.from(root.querySelectorAll<HTMLElement>(interactiveSelector))) {
                collected.push(el);
              }
              for (const host of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
                if (host.shadowRoot) {
                  visitRoot(host.shadowRoot);
                }
              }
            };
            visitRoot(document);

            const isTop = window === window.top;
            const prefix = isTop ? "e" : `f${Math.abs(window.location.href.length % 99)}e`;
            const elements: Array<Record<string, unknown>> = [];
            const seen = new Set<HTMLElement>();
            let idx = 0;

            for (const el of collected) {
              if (seen.has(el)) continue;
              seen.add(el);
              const tag = el.tagName.toLowerCase();
              const inputEl = el as HTMLInputElement;
              const isFileInput = tag === "input" && inputEl.type === "file";
              const rect = el.getBoundingClientRect();
              if (!isFileInput && (rect.width <= 0 || rect.height <= 0)) continue;
              const style = window.getComputedStyle(el);
              if (!isFileInput && (style.visibility === "hidden" || style.display === "none" || style.opacity === "0")) continue;

              idx += 1;
              if (idx > (isTop ? 120 : 30)) break;
              const ref = `${prefix}${idx}`;
              el.setAttribute("data-pba-ref", ref);

              const type = inputEl.type || undefined;
              const isSensitive = type === "password";

              elements.push({
                ref,
                tag,
                role: el.getAttribute("role") || undefined,
                type,
                text: (el.innerText || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 120),
                label:
                  el.getAttribute("aria-label") ||
                  el.getAttribute("title") ||
                  (isFileInput ? `File upload${inputEl.accept ? ` (${inputEl.accept})` : ""}` : undefined),
                placeholder: inputEl.placeholder || undefined,
                value: isSensitive ? undefined : (inputEl.value ? String(inputEl.value).slice(0, 120) : undefined),
                href: (el as HTMLAnchorElement).href || undefined,
                disabled: Boolean((el as HTMLButtonElement).disabled),
                isSensitive,
                rect: {
                  x: Math.round(rect.x),
                  y: Math.round(rect.y),
                  width: Math.round(rect.width),
                  height: Math.round(rect.height),
                },
              });
            }

            const textContent = (document.body?.innerText || "")
              .replace(/\s+\n/g, "\n")
              .replace(/\n{3,}/g, "\n\n")
              .trim()
              .slice(0, isTop ? 8000 : 1500);

            return {
              isTop,
              url: window.location.href,
              title: document.title,
              textContent,
              elements,
            };
          },
        });

        const frames = results
          .map((r) => r.result as { isTop: boolean; url: string; title: string; textContent: string; elements: Array<Record<string, unknown>> } | undefined)
          .filter((r): r is NonNullable<typeof r> => Boolean(r));

        const topFrame = frames.find((f) => f.isTop) ?? frames[0];
        const mergedText = frames
          .map((f) => (f.isTop ? f.textContent : f.textContent ? `\n[iframe ${f.url}]\n${f.textContent}` : ""))
          .filter(Boolean)
          .join("\n")
          .slice(0, 10_000);
        const mergedElements = frames.flatMap((f) => f.elements).slice(0, 150);

        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: true,
          data: {
            tabId: targetTabId,
            url: topFrame?.url ?? tab.url ?? "",
            title: topFrame?.title ?? tab.title ?? "",
            textContent: mergedText,
            elements: mergedElements,
          },
        });
        return;
      }
      case "click": {
        const tab = await resolveTargetTab(msg.args.tabId);
        assertScriptableUrl(tab.url);
        const targetTabId = tab.id!;
        const ref = String(msg.args.ref ?? "");
        const button = msg.args.button === "right" ? "right" : "left";
        const doubleClick = Boolean(msg.args.doubleClick);

        const results = await browser.scripting.executeScript({
          target: { tabId: targetTabId, allFrames: true },
          args: [ref, button, doubleClick],
          func: (elRef: string, btn: string, dbl: boolean) => {
            const findInRoot = (root: Document | ShadowRoot): HTMLElement | null => {
              const direct = root.querySelector<HTMLElement>(`[data-pba-ref="${CSS.escape(elRef)}"]`);
              if (direct) return direct;
              for (const host of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
                if (host.shadowRoot) {
                  const nested = findInRoot(host.shadowRoot);
                  if (nested) return nested;
                }
              }
              return null;
            };
            const el = findInRoot(document);
            if (!el) return null;
            el.scrollIntoView({ behavior: "instant", block: "center" });
            el.focus();
            const rect = el.getBoundingClientRect();
            const opts: MouseEventInit = {
              bubbles: true,
              cancelable: true,
              view: window,
              clientX: rect.left + rect.width / 2,
              clientY: rect.top + rect.height / 2,
              button: btn === "right" ? 2 : 0,
            };
            el.dispatchEvent(new PointerEvent("pointerdown", opts));
            el.dispatchEvent(new MouseEvent("mousedown", opts));
            el.dispatchEvent(new PointerEvent("pointerup", opts));
            el.dispatchEvent(new MouseEvent("mouseup", opts));
            if (btn === "right") {
              el.dispatchEvent(new MouseEvent("contextmenu", opts));
            } else {
              el.click();
              if (dbl) {
                el.dispatchEvent(new MouseEvent("dblclick", opts));
              }
            }
            return { ok: true, ref: elRef, tag: el.tagName.toLowerCase(), text: (el.innerText || "").trim().slice(0, 60) };
          },
        });

        const match = results.map((r) => r.result).find(Boolean) as { ok: boolean } | undefined;
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: Boolean(match?.ok),
          data: match,
          error: match ? undefined : `Element "${ref}" not found on page. Call read_page first to refresh refs.`,
        });
        return;
      }
      case "type_text": {
        const tab = await resolveTargetTab(msg.args.tabId);
        assertScriptableUrl(tab.url);
        const targetTabId = tab.id!;
        const ref = String(msg.args.ref ?? "");
        const text = String(msg.args.text ?? "");
        const clearFirst = msg.args.clearFirst !== false;
        const submit = Boolean(msg.args.submit);

        const results = await browser.scripting.executeScript({
          target: { tabId: targetTabId, allFrames: true },
          args: [ref, text, clearFirst, submit],
          func: (elRef: string, value: string, clear: boolean, shouldSubmit: boolean) => {
            const findInRoot = (root: Document | ShadowRoot): HTMLElement | null => {
              const direct = root.querySelector<HTMLElement>(`[data-pba-ref="${CSS.escape(elRef)}"]`);
              if (direct) return direct;
              for (const host of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
                if (host.shadowRoot) {
                  const nested = findInRoot(host.shadowRoot);
                  if (nested) return nested;
                }
              }
              return null;
            };
            const el = findInRoot(document);
            if (!el) return null;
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
              el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
              el.dispatchEvent(new KeyboardEvent("keypress", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
              el.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
              const form = el.closest("form");
              if (form) {
                try {
                  form.requestSubmit();
                } catch {
                  form.submit();
                }
              }
            }

            return { ok: true, ref: elRef, submitted: shouldSubmit };
          },
        });

        const match = results.map((r) => r.result).find(Boolean) as { ok: boolean; error?: string } | undefined;
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: Boolean(match?.ok),
          data: match,
          error: match?.error ?? (match ? undefined : `Element "${ref}" not found. Call read_page first.`),
        });
        return;
      }
      case "press_key": {
        const tab = await resolveTargetTab(msg.args.tabId);
        assertScriptableUrl(tab.url);
        const targetTabId = tab.id!;
        const key = String(msg.args.key ?? "Enter");
        const modifiers = Array.isArray(msg.args.modifiers) ? (msg.args.modifiers as string[]) : [];
        await browser.scripting.executeScript({
          target: { tabId: targetTabId },
          args: [key, modifiers],
          func: (k: string, mods: string[]) => {
            const target = (document.activeElement as HTMLElement | null) || document.body;
            const opts: KeyboardEventInit = {
              key: k,
              bubbles: true,
              cancelable: true,
              altKey: mods.includes("Alt"),
              ctrlKey: mods.includes("Control"),
              metaKey: mods.includes("Meta"),
              shiftKey: mods.includes("Shift"),
            };
            target.dispatchEvent(new KeyboardEvent("keydown", opts));
            target.dispatchEvent(new KeyboardEvent("keypress", opts));
            target.dispatchEvent(new KeyboardEvent("keyup", opts));
            if (k === "Enter") {
              const form = target.closest?.("form");
              if (form) {
                try {
                  form.requestSubmit();
                } catch {
                  // ignore
                }
              }
            }
          },
        });
        sendMsg(ws, { type: "tool_result", requestId: msg.requestId, ok: true, data: { key, modifiers } });
        return;
      }
      case "select_option": {
        const tab = await resolveTargetTab(msg.args.tabId);
        assertScriptableUrl(tab.url);
        const targetTabId = tab.id!;
        const ref = String(msg.args.ref ?? "");
        const value = String(msg.args.value ?? "");
        const results = await browser.scripting.executeScript({
          target: { tabId: targetTabId, allFrames: true },
          args: [ref, value],
          func: (elRef: string, val: string) => {
            const el = document.querySelector<HTMLSelectElement>(`[data-pba-ref="${CSS.escape(elRef)}"]`);
            if (!el || el.tagName.toLowerCase() !== "select") return null;
            const lower = val.toLowerCase();
            const opt =
              Array.from(el.options).find((o) => o.value === val || o.text.trim() === val) ??
              Array.from(el.options).find((o) => o.value.toLowerCase() === lower || o.text.trim().toLowerCase() === lower);
            if (!opt) return { ok: false, error: `Option "${val}" not found.` };
            el.value = opt.value;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            return { ok: true, value: opt.value, label: opt.text.trim() };
          },
        });
        const match = results.map((r) => r.result).find(Boolean) as { ok: boolean; error?: string } | undefined;
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: Boolean(match?.ok),
          data: match,
          error: match?.error ?? (match ? undefined : `Select element "${ref}" not found.`),
        });
        return;
      }
      case "scroll": {
        const tab = await resolveTargetTab(msg.args.tabId);
        assertScriptableUrl(tab.url);
        const targetTabId = tab.id!;
        const direction = String(msg.args.direction ?? "down");
        const amount = Number(msg.args.amount ?? 500);
        const ref = typeof msg.args.ref === "string" && msg.args.ref.trim() ? msg.args.ref.trim() : null;
        await browser.scripting.executeScript({
          target: { tabId: targetTabId },
          args: [direction, amount, ref],
          func: (dir: string, px: number, elRef: string | null) => {
            const dx = dir === "left" ? -px : dir === "right" ? px : 0;
            const dy = dir === "up" ? -px : dir === "down" ? px : 0;
            if (elRef) {
              const el = document.querySelector<HTMLElement>(`[data-pba-ref="${CSS.escape(elRef)}"]`);
              if (el) {
                el.scrollBy({ left: dx, top: dy, behavior: "smooth" });
                return;
              }
            }
            window.scrollBy({ left: dx, top: dy, behavior: "smooth" });
          },
        });
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: true,
          data: { direction, amount, ref },
        });
        return;
      }
      case "wait_for": {
        const text = typeof msg.args.text === "string" && msg.args.text.trim() ? msg.args.text.trim() : null;
        const maxMs = Math.min(Math.max(Number(msg.args.ms ?? (text ? 10_000 : 1500)), 100), 30_000);
        if (!text) {
          await new Promise((resolve) => setTimeout(resolve, maxMs));
          sendMsg(ws, { type: "tool_result", requestId: msg.requestId, ok: true, data: { waitedMs: maxMs } });
          return;
        }
        const tab = await resolveTargetTab(msg.args.tabId);
        assertScriptableUrl(tab.url);
        const targetTabId = tab.id!;
        const startedAt = Date.now();
        let found = false;
        while (Date.now() - startedAt < maxMs) {
          const [res] = await browser.scripting.executeScript({
            target: { tabId: targetTabId },
            args: [text],
            func: (needle: string) => (document.body?.innerText || "").toLowerCase().includes(needle.toLowerCase()),
          });
          if (res?.result) {
            found = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 300));
        }
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: found,
          data: { text, found, elapsedMs: Date.now() - startedAt },
          error: found ? undefined : `Timed out waiting for text "${text}" after ${maxMs}ms.`,
        });
        return;
      }
      case "upload_file": {
        const tab = await resolveTargetTab(msg.args.tabId);
        assertScriptableUrl(tab.url);
        const targetTabId = tab.id!;
        const ref = String(msg.args.ref ?? "");
        const fileName = String(msg.args.fileName ?? "image.png");
        const mimeType = String(msg.args.mimeType ?? "image/png");
        const dataBase64 = String(msg.args.dataBase64 ?? "");

        const results = await browser.scripting.executeScript({
          target: { tabId: targetTabId, allFrames: true },
          args: [ref, fileName, mimeType, dataBase64],
          func: (elRef: string, name: string, type: string, b64: string) => {
            const findInRoot = (root: Document | ShadowRoot): HTMLElement | null => {
              const direct = root.querySelector<HTMLElement>(`[data-pba-ref="${CSS.escape(elRef)}"]`);
              if (direct) return direct;
              for (const host of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
                if (host.shadowRoot) {
                  const nested = findInRoot(host.shadowRoot);
                  if (nested) return nested;
                }
              }
              return null;
            };
            let el = findInRoot(document);
            if (!el) return null;
            if (!(el instanceof HTMLInputElement && el.type === "file")) {
              const nestedInput = el.querySelector<HTMLInputElement>('input[type="file"]');
              if (nestedInput) {
                el = nestedInput;
              } else {
                return { ok: false, error: `Element "${elRef}" is not a file input (<input type="file">).` };
              }
            }
            const binary = atob(b64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i += 1) {
              bytes[i] = binary.charCodeAt(i);
            }
            const file = new File([bytes], name, { type });
            const dt = new DataTransfer();
            dt.items.add(file);
            (el as HTMLInputElement).files = dt.files;
            el.dispatchEvent(new Event("input", { bubbles: true }));
            el.dispatchEvent(new Event("change", { bubbles: true }));
            return { ok: true, ref: elRef, fileName: name, sizeBytes: bytes.length };
          },
        });

        const match = results.map((r) => r.result).find(Boolean) as { ok: boolean; error?: string } | undefined;
        sendMsg(ws, {
          type: "tool_result",
          requestId: msg.requestId,
          ok: Boolean(match?.ok),
          data: match,
          error: match?.error ?? (match ? undefined : `File input "${ref}" not found. Call read_page first.`),
        });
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
