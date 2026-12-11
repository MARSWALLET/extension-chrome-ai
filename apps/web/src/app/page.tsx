"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Bot,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  LogOut,
  MessageSquare,
  MonitorSmartphone,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  User,
  Wifi,
  WifiOff,
  Wrench,
  XCircle,
} from "lucide-react";
import type {
  BrowserDto,
  ChatDto,
  CreatePairingCodeResponse,
  ServerToWebMessage,
} from "@agent/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Markdown } from "@/components/markdown";
import { apiFetch } from "@/lib/api";
import { getWsUrl } from "@/lib/ws";

interface MessageDto {
  id: string;
  chatId: string;
  role: "user" | "assistant";
  content: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  createdAt: string;
}

interface StepDto {
  id: string;
  runId: string;
  stepIndex: number;
  toolName: string;
  args: Record<string, unknown>;
  status?: "started" | "completed" | "failed" | "awaiting_approval";
  result?: unknown;
  screenshotDataUrl?: string | null;
  error?: string | null;
  createdAt?: string;
}

function formatRelativeTime(iso: string | null): string {
  if (!iso) return "Never";
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 10) return "Just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return new Date(iso).toLocaleDateString();
}

export default function HomePage() {
  const router = useRouter();
  const [status, setStatus] = useState<"loading" | "authenticated">("loading");
  const [activeTab, setActiveTab] = useState<"chat" | "browsers">("chat");
  const [serverHealthy, setServerHealthy] = useState<boolean | null>(null);
  const [wsConnected, setWsConnected] = useState(false);

  // Browsers state
  const [browsers, setBrowsers] = useState<BrowserDto[]>([]);
  const [loadingBrowsers, setLoadingBrowsers] = useState(false);
  const [pairCode, setPairCode] = useState<CreatePairingCodeResponse | null>(null);
  const [generatingCode, setGeneratingCode] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");

  // Chats state
  const [chats, setChats] = useState<ChatDto[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [steps, setSteps] = useState<StepDto[]>([]);
  const [selectedBrowserId, setSelectedBrowserId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [runProgress, setRunProgress] = useState<{ step: number; maxSteps: number } | null>(null);

  const [error, setError] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const activeChatIdRef = useRef<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    activeChatIdRef.current = activeChatId;
  }, [activeChatId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, steps, sending]);

  const loadBrowsers = useCallback(async () => {
    setLoadingBrowsers(true);
    try {
      const res = await apiFetch<{ browsers: BrowserDto[] }>("/api/browsers");
      if (res.ok && res.data) {
        setBrowsers(res.data.browsers);
        const firstOnline = res.data.browsers.find((b) => !b.revokedAt && b.online);
        const firstActive = res.data.browsers.find((b) => !b.revokedAt);
        setSelectedBrowserId((cur) => cur ?? firstOnline?.id ?? firstActive?.id ?? null);
      }
    } finally {
      setLoadingBrowsers(false);
    }
  }, []);

  const loadChatDetails = useCallback(async (chatId: string) => {
    const res = await apiFetch<{ chat: ChatDto; messages: MessageDto[]; steps: StepDto[] }>(
      `/api/chats/${chatId}`,
    );
    if (res.ok && res.data) {
      setMessages(res.data.messages);
      setSteps(
        res.data.steps.map((s) => ({
          ...s,
          status: s.error ? "failed" : "completed",
        })),
      );
      if (res.data.chat.browserId) {
        setSelectedBrowserId(res.data.chat.browserId);
      }
    }
  }, []);

  const loadChats = useCallback(async () => {
    const res = await apiFetch<{ chats: ChatDto[] }>("/api/chats");
    if (res.ok && res.data) {
      setChats(res.data.chats);
      if (!activeChatIdRef.current && res.data.chats.length > 0) {
        const first = res.data.chats[0]!;
        setActiveChatId(first.id);
        await loadChatDetails(first.id);
      }
    }
  }, [loadChatDetails]);

  useEffect(() => {
    let active = true;
    (async () => {
      const me = await apiFetch<{ authenticated: boolean }>("/api/auth/me");
      if (!active) return;
      if (!me.ok) {
        router.replace("/login");
        return;
      }
      setStatus("authenticated");

      const health = await apiFetch<{ status: string; db: string }>("/health");
      if (active) {
        setServerHealthy(health.ok && health.data?.status === "ok");
      }

      if (active) {
        await Promise.all([loadBrowsers(), loadChats()]);
      }
    })();
    return () => {
      active = false;
    };
  }, [router, loadBrowsers, loadChats]);

  useEffect(() => {
    if (status !== "authenticated") return;
    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    const connect = () => {
      if (closed) return;
      const ws = new WebSocket(`${getWsUrl()}/ws/web`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (closed) return;
        setWsConnected(true);
        pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
          }
        }, 25_000);
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as ServerToWebMessage;
          if (msg.type === "browser_status") {
            setBrowsers((prev) => {
              const exists = prev.some((b) => b.id === msg.browserId);
              if (!exists) {
                void loadBrowsers();
                return prev;
              }
              return prev.map((b) =>
                b.id === msg.browserId
                  ? { ...b, name: msg.name, online: msg.online, lastSeenAt: msg.lastSeenAt }
                  : b,
              );
            });
            if (msg.online) {
              setSelectedBrowserId((cur) => cur ?? msg.browserId);
            }
          } else if (msg.type === "step_event" && msg.chatId === activeChatIdRef.current) {
            setSteps((prev) => {
              const idx = prev.findIndex((s) => s.id === msg.stepId);
              const nextItem: StepDto = {
                id: msg.stepId,
                runId: msg.runId,
                stepIndex: msg.stepIndex,
                toolName: msg.toolName,
                args: msg.args,
                status: msg.status,
                result: msg.result,
                error: msg.error ?? null,
                screenshotDataUrl: msg.screenshotDataUrl ?? null,
              };
              if (idx >= 0) {
                const copy = [...prev];
                copy[idx] = nextItem;
                return copy;
              }
              return [...prev, nextItem];
            });
          } else if (msg.type === "run_status" && msg.chatId === activeChatIdRef.current) {
            if (msg.status === "running") {
              setRunProgress({ step: msg.currentStep, maxSteps: msg.maxSteps });
            } else {
              setRunProgress(null);
            }
          }
        } catch {
          // Ignore invalid payloads
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (!closed) {
          reconnectTimer = setTimeout(connect, 3000);
        }
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      wsRef.current?.close();
    };
  }, [status, loadBrowsers]);

  async function handleLogout() {
    await apiFetch("/api/auth/logout", { method: "POST" });
    router.replace("/login");
  }

  async function handleCreateChat(): Promise<string | null> {
    setError(null);
    const res = await apiFetch<{ chat: ChatDto }>("/api/chats", {
      method: "POST",
      body: JSON.stringify({ browserId: selectedBrowserId }),
    });
    if (!res.ok || !res.data) {
      setError(res.error ?? "Failed to create chat");
      return null;
    }
    const created = res.data.chat;
    setChats((prev) => [created, ...prev]);
    setActiveChatId(created.id);
    setMessages([]);
    setSteps([]);
    return created.id;
  }

  async function handleSelectChat(chatId: string) {
    setActiveChatId(chatId);
    setError(null);
    await loadChatDetails(chatId);
  }

  async function handleDeleteChat(chatId: string) {
    setError(null);
    const res = await apiFetch(`/api/chats/${chatId}`, { method: "DELETE" });
    if (!res.ok) {
      setError(res.error ?? "Failed to delete chat");
      return;
    }
    setChats((prev) => prev.filter((c) => c.id !== chatId));
    if (activeChatId === chatId) {
      setActiveChatId(null);
      setMessages([]);
      setSteps([]);
    }
  }

  async function handleSendMessage(e?: React.FormEvent) {
    e?.preventDefault();
    const content = draft.trim();
    if (!content || sending) return;

    setError(null);
    setSending(true);
    setDraft("");

    let chatId = activeChatId;
    if (!chatId) {
      chatId = await handleCreateChat();
      if (!chatId) {
        setSending(false);
        setDraft(content);
        return;
      }
    }

    const optimisticUser: MessageDto = {
      id: `temp-${Date.now()}`,
      chatId,
      role: "user",
      content,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);

    try {
      const res = await apiFetch<{
        chatTitle: string;
        userMessage: MessageDto | null;
        assistantMessage: MessageDto;
      }>(`/api/chats/${chatId}/messages`, {
        method: "POST",
        body: JSON.stringify({ content, browserId: selectedBrowserId }),
      });

      if (!res.ok || !res.data) {
        setError(res.error ?? "Failed to get AI response");
        return;
      }

      setMessages((prev) => [
        ...prev.filter((m) => m.id !== optimisticUser.id),
        ...(res.data!.userMessage ? [res.data!.userMessage] : [optimisticUser]),
        res.data!.assistantMessage,
      ]);

      setChats((prev) =>
        prev.map((c) => (c.id === chatId ? { ...c, title: res.data!.chatTitle } : c)),
      );
    } finally {
      setSending(false);
      setRunProgress(null);
    }
  }

  async function handleGeneratePairCode() {
    setError(null);
    setGeneratingCode(true);
    try {
      const res = await apiFetch<CreatePairingCodeResponse>("/api/browsers/pair-code", {
        method: "POST",
      });
      if (!res.ok || !res.data) {
        setError(res.error ?? "Failed to generate pairing code");
        return;
      }
      setPairCode(res.data);
      setCopiedCode(false);
    } finally {
      setGeneratingCode(false);
    }
  }

  async function handleCopyCode() {
    if (!pairCode) return;
    await navigator.clipboard.writeText(pairCode.code);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
  }

  async function handleRename(id: string) {
    const trimmed = editingName.trim();
    if (!trimmed) return;
    setError(null);
    const res = await apiFetch<{ browser: BrowserDto }>(`/api/browsers/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ name: trimmed }),
    });
    if (!res.ok || !res.data) {
      setError(res.error ?? "Failed to rename browser");
      return;
    }
    setBrowsers((prev) => prev.map((b) => (b.id === id ? res.data!.browser : b)));
    setEditingId(null);
    setEditingName("");
  }

  async function handleRevoke(id: string) {
    setError(null);
    const res = await apiFetch<{ browser: BrowserDto }>(`/api/browsers/${id}/revoke`, {
      method: "POST",
    });
    if (!res.ok || !res.data) {
      setError(res.error ?? "Failed to revoke browser");
      return;
    }
    setBrowsers((prev) => prev.map((b) => (b.id === id ? res.data!.browser : b)));
  }

  if (status === "loading") {
    return (
      <main className="flex min-h-screen items-center justify-center p-4">
        <p className="text-sm text-muted-foreground">Checking session...</p>
      </main>
    );
  }

  const activeBrowsers = browsers.filter((b) => !b.revokedAt);
  const onlineCount = activeBrowsers.filter((b) => b.online).length;
  const revokedBrowsers = browsers.filter((b) => Boolean(b.revokedAt));
  const selectedBrowser = activeBrowsers.find((b) => b.id === selectedBrowserId) ?? null;

  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <MonitorSmartphone className="h-5 w-5 text-primary" />
              <span className="font-semibold tracking-tight">Personal Browser Agent</span>
            </div>
            <nav className="flex items-center gap-1">
              <Button
                variant={activeTab === "chat" ? "default" : "ghost"}
                size="sm"
                onClick={() => setActiveTab("chat")}
              >
                <MessageSquare className="h-4 w-4" />
                Chat
              </Button>
              <Button
                variant={activeTab === "browsers" ? "default" : "ghost"}
                size="sm"
                onClick={() => setActiveTab("browsers")}
              >
                <Wifi className="h-4 w-4" />
                Browsers
                <Badge variant={onlineCount > 0 ? "success" : "secondary"} className="ml-1">
                  {onlineCount} online
                </Badge>
              </Button>
            </nav>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant={serverHealthy ? "success" : "destructive"}>
              {serverHealthy === null ? "Checking..." : serverHealthy ? "API Healthy" : "API Down"}
            </Badge>
            <Badge variant={wsConnected ? "success" : "secondary"}>
              {wsConnected ? "Live" : "Reconnecting..."}
            </Badge>
            <Button variant="outline" size="sm" onClick={handleLogout}>
              <LogOut className="h-4 w-4" />
              Sign out
            </Button>
          </div>
        </div>
      </header>

      {error && (
        <div className="mx-auto mt-3 w-full max-w-6xl px-4">
          <div className="rounded-md bg-destructive/10 px-4 py-2.5 text-sm text-destructive" role="alert">
            {error}
          </div>
        </div>
      )}

      {activeTab === "chat" ? (
        <main className="mx-auto grid w-full max-w-6xl flex-1 grid-cols-1 gap-4 p-4 md:grid-cols-[240px_1fr]">
          {/* Sidebar */}
          <aside className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3">
            <Button className="w-full" size="sm" onClick={handleCreateChat}>
              <Plus className="h-4 w-4" />
              New Chat
            </Button>

            <div className="flex flex-1 flex-col gap-1 overflow-y-auto">
              {chats.length === 0 ? (
                <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                  No chats yet. Send a message to start!
                </p>
              ) : (
                chats.map((chat) => (
                  <div
                    key={chat.id}
                    className={`group flex items-center justify-between gap-1 rounded-md px-2.5 py-2 text-sm transition-colors ${
                      chat.id === activeChatId
                        ? "bg-primary/10 font-medium text-primary"
                        : "hover:bg-muted/60"
                    }`}
                  >
                    <button
                      type="button"
                      className="flex-1 truncate text-left"
                      onClick={() => void handleSelectChat(chat.id)}
                    >
                      {chat.title}
                    </button>
                    <button
                      type="button"
                      title="Delete chat"
                      className="opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
                      onClick={() => void handleDeleteChat(chat.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </aside>

          {/* Chat Area */}
          <section className="flex h-[calc(100vh-120px)] flex-col rounded-lg border border-border bg-card">
            {/* Target browser bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
              <div className="flex items-center gap-2 text-sm">
                <span className="text-muted-foreground">Target browser:</span>
                <select
                  className="rounded-md border border-border bg-background px-2.5 py-1 text-sm"
                  value={selectedBrowserId ?? ""}
                  onChange={(e) => setSelectedBrowserId(e.target.value || null)}
                >
                  <option value="">No browser (chat only)</option>
                  {activeBrowsers.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.online ? "Online" : "Offline"})
                    </option>
                  ))}
                </select>
                {selectedBrowser && (
                  <Badge variant={selectedBrowser.online ? "success" : "secondary"}>
                    {selectedBrowser.online ? "Connected" : "Offline"}
                  </Badge>
                )}
              </div>
              {runProgress && (
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                  Step {runProgress.step} / {runProgress.maxSteps}
                </div>
              )}
            </div>

            {/* Messages + Tool Steps */}
            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              {messages.length === 0 && steps.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                  <Bot className="h-10 w-10 text-primary/70" />
                  <h2 className="text-base font-semibold">Ready to control your browser</h2>
                  <p className="max-w-md text-sm text-muted-foreground">
                    Ask me to list your open tabs, open a website, read the current page, click buttons, or fill forms.
                  </p>
                </div>
              ) : (
                <>
                  {messages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`flex gap-3 ${msg.role === "user" ? "justify-end" : "justify-start"}`}
                    >
                      {msg.role === "assistant" && (
                        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                          <Bot className="h-4 w-4" />
                        </div>
                      )}
                      <div
                        className={`max-w-[80%] rounded-lg px-3.5 py-2.5 ${
                          msg.role === "user"
                            ? "bg-primary text-primary-foreground"
                            : "border border-border bg-muted/30"
                        }`}
                      >
                        {msg.role === "assistant" ? (
                          <Markdown content={msg.content} />
                        ) : (
                          <p className="whitespace-pre-wrap text-sm">{msg.content}</p>
                        )}
                      </div>
                      {msg.role === "user" && (
                        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                          <User className="h-4 w-4" />
                        </div>
                      )}
                    </div>
                  ))}

                  {steps.length > 0 && (
                    <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
                      <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                        <Wrench className="h-3.5 w-3.5" />
                        Browser Actions ({steps.length})
                      </p>
                      <div className="space-y-1.5">
                        {steps.slice(-8).map((step) => (
                          <div
                            key={step.id}
                            className="rounded-md border border-border/70 bg-background px-3 py-2 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                {step.status === "started" ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                                ) : step.status === "failed" || step.error ? (
                                  <XCircle className="h-3.5 w-3.5 text-destructive" />
                                ) : (
                                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                                )}
                                <span className="font-mono font-medium">{step.toolName}</span>
                                {Object.keys(step.args).length > 0 && (
                                  <span className="truncate font-mono text-muted-foreground">
                                    {JSON.stringify(step.args)}
                                  </span>
                                )}
                              </div>
                            </div>
                            {step.error && (
                              <p className="mt-1 text-destructive">{step.error}</p>
                            )}
                            {step.screenshotDataUrl && (
                              <img
                                src={step.screenshotDataUrl}
                                alt="Browser screenshot"
                                className="mt-2 max-h-64 rounded border border-border object-contain"
                              />
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {sending && (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin text-primary" />
                      <span>Agent is thinking...</span>
                    </div>
                  )}
                </>
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* Composer */}
            <form onSubmit={handleSendMessage} className="border-t border-border p-3">
              <div className="flex gap-2">
                <Input
                  placeholder={
                    selectedBrowser?.online
                      ? `Tell ${selectedBrowser.name} what to do...`
                      : "Ask the AI anything (or pair a browser to control Chrome)..."
                  }
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  disabled={sending}
                />
                <Button type="submit" disabled={sending || !draft.trim()}>
                  {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  Send
                </Button>
              </div>
            </form>
          </section>
        </main>
      ) : (
        <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 md:p-6">
          <Card>
            <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <KeyRound className="h-5 w-5 text-primary" />
                  Pair a Chrome Browser
                </CardTitle>
                <CardDescription className="mt-1">
                  Generate a one-time pairing code and paste it into the Personal Browser Agent Chrome extension.
                </CardDescription>
              </div>
              <Button onClick={handleGeneratePairCode} disabled={generatingCode}>
                {generatingCode ? "Generating..." : "Generate Pairing Code"}
              </Button>
            </CardHeader>
            {pairCode && (
              <CardContent>
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-4">
                  <div>
                    <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                      One-time Pairing Code
                    </p>
                    <p className="mt-1 font-mono text-2xl font-bold tracking-widest">{pairCode.code}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Expires at {new Date(pairCode.expiresAt).toLocaleTimeString()}
                    </p>
                  </div>
                  <Button variant="outline" size="sm" onClick={handleCopyCode}>
                    {copiedCode ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                    {copiedCode ? "Copied" : "Copy code"}
                  </Button>
                </div>
              </CardContent>
            )}
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-4 space-y-0">
              <div>
                <CardTitle>Paired Browsers</CardTitle>
                <CardDescription className="mt-1">
                  Live connection status of your Chrome extensions.
                </CardDescription>
              </div>
              <Button variant="outline" size="sm" onClick={loadBrowsers} disabled={loadingBrowsers}>
                <RefreshCw className={`h-4 w-4 ${loadingBrowsers ? "animate-spin" : ""}`} />
                Refresh
              </Button>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {activeBrowsers.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  No paired browsers yet. Generate a pairing code above and enter it in your Chrome extension.
                </p>
              ) : (
                activeBrowsers.map((browser) => (
                  <div
                    key={browser.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3.5"
                  >
                    <div className="flex items-center gap-3">
                      {browser.online ? (
                        <Wifi className="h-4 w-4 text-emerald-600" />
                      ) : (
                        <WifiOff className="h-4 w-4 text-muted-foreground" />
                      )}
                      <div>
                        {editingId === browser.id ? (
                          <form
                            className="flex items-center gap-2"
                            onSubmit={(e) => {
                              e.preventDefault();
                              void handleRename(browser.id);
                            }}
                          >
                            <Input
                              value={editingName}
                              onChange={(e) => setEditingName(e.target.value)}
                              className="h-8 w-52"
                              autoFocus
                            />
                            <Button type="submit" size="sm">
                              Save
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setEditingId(null);
                                setEditingName("");
                              }}
                            >
                              Cancel
                            </Button>
                          </form>
                        ) : (
                          <div className="flex items-center gap-2">
                            <span className="font-medium">{browser.name}</span>
                            <Badge variant={browser.online ? "success" : "secondary"}>
                              {browser.online ? "Online" : "Offline"}
                            </Badge>
                          </div>
                        )}
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          Last seen: {browser.online ? "Active now" : formatRelativeTime(browser.lastSeenAt)} · Paired{" "}
                          {new Date(browser.pairedAt).toLocaleDateString()}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setEditingId(browser.id);
                          setEditingName(browser.name);
                        }}
                      >
                        <Pencil className="h-4 w-4" />
                        Rename
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => handleRevoke(browser.id)}>
                        <Trash2 className="h-4 w-4" />
                        Revoke
                      </Button>
                    </div>
                  </div>
                ))
              )}

              {revokedBrowsers.length > 0 && (
                <div className="mt-3 border-t border-border pt-3">
                  <p className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    Revoked Browsers
                  </p>
                  <div className="flex flex-col gap-2">
                    {revokedBrowsers.map((browser) => (
                      <div
                        key={browser.id}
                        className="flex items-center justify-between rounded-md bg-muted/40 px-3 py-2 text-sm text-muted-foreground"
                      >
                        <span>{browser.name}</span>
                        <Badge variant="secondary">Revoked</Badge>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </main>
      )}
    </div>
  );
}
