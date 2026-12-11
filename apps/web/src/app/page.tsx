"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  Download,
  HelpCircle,
  History,
  ImagePlus,
  Loader2,
  MessageSquarePlus,
  Settings,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type {
  BrowserDto,
  ChatDto,
  EmailDto,
  MdFileDto,
  MemoryDto,
  ScheduledTaskDto,
  ServerToWebMessage,
} from "@agent/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Markdown } from "@/components/markdown";
import {
  ALL_BROWSERS_VALUE,
  NO_BROWSER_VALUE,
  PromptComposer,
  fileToBase64,
} from "@/components/prompt-composer";
import { SettingsModal, type SettingsTab } from "@/components/settings-modal";
import { ToolCallGroup, type ToolStepItem } from "@/components/tool-call-group";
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

interface PendingImageUploadRequest {
  chatId: string;
  requestId: string;
  prompt: string;
  accept: string;
}

interface PendingUserQuestionRequest {
  chatId: string;
  requestId: string;
  question: string;
}

interface PendingApprovalRequest {
  chatId: string;
  requestId: string;
  stepId: string;
  toolName: string;
  args: Record<string, unknown>;
  reason?: string;
}

const ChatMessageRow = memo(function ChatMessageRow({
  msg,
  attachedSteps,
}: {
  msg: MessageDto;
  attachedSteps?: ToolStepItem[];
}) {
  return (
    <div className="space-y-2">
      {msg.role === "user" ? (
        <div className="flex justify-end">
          <div className="max-w-[82%] rounded-2xl bg-primary px-4 py-2.5 text-sm text-primary-foreground">
            <p className="whitespace-pre-wrap">{msg.content}</p>
          </div>
        </div>
      ) : (
        <div className="space-y-1.5">
          {attachedSteps && attachedSteps.length > 0 && <ToolCallGroup steps={attachedSteps} />}
          <div className="px-1">
            <Markdown content={msg.content} />
          </div>
        </div>
      )}
    </div>
  );
});

export default function HomePage() {
  const router = useRouter();
  const [status, setStatus] = useState<"loading" | "authenticated">("loading");
  const [wsConnected, setWsConnected] = useState(false);

  // Minimal drawers / unified settings modal
  const [historyOpen, setHistoryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("browsers");

  // Data state
  const [browsers, setBrowsers] = useState<BrowserDto[]>([]);
  const [loadingBrowsers, setLoadingBrowsers] = useState(false);
  const [refFiles, setRefFiles] = useState<MdFileDto[]>([]);
  const [emails, setEmails] = useState<EmailDto[]>([]);
  const [postalConfigured, setPostalConfigured] = useState(false);
  const [postalFromEmail, setPostalFromEmail] = useState<string | null>(null);
  const [loadingEmails, setLoadingEmails] = useState(false);
  const [hasNewEmail, setHasNewEmail] = useState(false);
  const [memories, setMemories] = useState<MemoryDto[]>([]);
  const [schedules, setSchedules] = useState<ScheduledTaskDto[]>([]);

  // Chat state
  const [chats, setChats] = useState<ChatDto[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [steps, setSteps] = useState<ToolStepItem[]>([]);
  const [browserTarget, setBrowserTarget] = useState<string>(ALL_BROWSERS_VALUE);
  const [approvalMode, setApprovalMode] = useState<"auto" | "ask_first">("auto");
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [activeRunSteps, setActiveRunSteps] = useState<ToolStepItem[]>([]);
  const [pendingImageReq, setPendingImageReq] = useState<PendingImageUploadRequest | null>(null);
  const [submittingImageResp, setSubmittingImageResp] = useState(false);
  const [pendingQuestion, setPendingQuestion] = useState<PendingUserQuestionRequest | null>(null);
  const [questionReply, setQuestionReply] = useState("");
  const [submittingQuestionResp, setSubmittingQuestionResp] = useState(false);
  const [pendingApproval, setPendingApproval] = useState<PendingApprovalRequest | null>(null);
  const [submittingApproval, setSubmittingApproval] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const activeChatIdRef = useRef<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const midRunImgInputRef = useRef<HTMLInputElement | null>(null);

  // Throttled streaming refs so 60Hz token bursts flush smoothly at ~12Hz without lagging tables
  const streamBufferRef = useRef("");
  const streamFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearStreamBuffer = useCallback(() => {
    streamBufferRef.current = "";
    if (streamFlushTimerRef.current) {
      clearTimeout(streamFlushTimerRef.current);
      streamFlushTimerRef.current = null;
    }
    setStreamingText("");
  }, []);

  useEffect(() => {
    activeChatIdRef.current = activeChatId;
  }, [activeChatId]);

  // Smooth scroll only when a full message is added
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  // Instant near-bottom follow during streaming / step updates (avoids smooth-scroll lag)
  useEffect(() => {
    const distanceFromBottom =
      document.documentElement.scrollHeight - (window.scrollY + window.innerHeight);
    if (distanceFromBottom < 260) {
      messagesEndRef.current?.scrollIntoView({ behavior: "auto" });
    }
  }, [streamingText, activeRunSteps.length, pendingQuestion, pendingApproval, pendingImageReq]);

  const loadBrowsers = useCallback(async () => {
    setLoadingBrowsers(true);
    try {
      const res = await apiFetch<{ browsers: BrowserDto[] }>("/api/browsers");
      if (res.ok && res.data) {
        setBrowsers(res.data.browsers);
        const online = res.data.browsers.filter((b) => !b.revokedAt && b.online);
        setBrowserTarget((cur) => {
          if (cur !== ALL_BROWSERS_VALUE && cur !== NO_BROWSER_VALUE) {
            const stillExists = res.data!.browsers.some((b) => b.id === cur && !b.revokedAt);
            if (stillExists) return cur;
          }
          if (online.length > 1) return ALL_BROWSERS_VALUE;
          if (online.length === 1) return online[0]!.id;
          return ALL_BROWSERS_VALUE;
        });
      }
    } finally {
      setLoadingBrowsers(false);
    }
  }, []);

  const loadChatDetails = useCallback(
    async (chatId: string) => {
      const res = await apiFetch<{ chat: ChatDto; messages: MessageDto[]; steps: ToolStepItem[] }>(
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
        setActiveRunSteps([]);
        clearStreamBuffer();
      }
    },
    [clearStreamBuffer],
  );

  const loadChats = useCallback(async () => {
    const res = await apiFetch<{ chats: ChatDto[] }>("/api/chats");
    if (res.ok && res.data) setChats(res.data.chats);
  }, []);

  const loadRefFiles = useCallback(async () => {
    const res = await apiFetch<{ files: MdFileDto[] }>("/api/files");
    if (res.ok && res.data) setRefFiles(res.data.files);
  }, []);

  const loadEmails = useCallback(async () => {
    setLoadingEmails(true);
    try {
      const res = await apiFetch<{ configured: boolean; fromEmail: string | null; emails: EmailDto[] }>(
        "/api/emails",
      );
      if (res.ok && res.data) {
        setEmails(res.data.emails);
        setPostalConfigured(res.data.configured);
        setPostalFromEmail(res.data.fromEmail);
      }
    } finally {
      setLoadingEmails(false);
    }
  }, []);

  const loadMemories = useCallback(async () => {
    const res = await apiFetch<{ memories: MemoryDto[] }>("/api/memories");
    if (res.ok && res.data) setMemories(res.data.memories);
  }, []);

  const loadSchedules = useCallback(async () => {
    const res = await apiFetch<{ schedules: ScheduledTaskDto[] }>("/api/schedules");
    if (res.ok && res.data) setSchedules(res.data.schedules);
  }, []);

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
      await Promise.all([
        loadBrowsers(),
        loadChats(),
        loadRefFiles(),
        loadEmails(),
        loadMemories(),
        loadSchedules(),
      ]);
    })();
    return () => {
      active = false;
    };
  }, [router, loadBrowsers, loadChats, loadRefFiles, loadEmails, loadMemories, loadSchedules]);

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
          } else if (msg.type === "step_event" && msg.chatId === activeChatIdRef.current) {
            const nextItem: ToolStepItem = {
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
            setActiveRunSteps((prev) => {
              const idx = prev.findIndex((s) => s.id === msg.stepId);
              if (idx >= 0) {
                const copy = [...prev];
                copy[idx] = nextItem;
                return copy;
              }
              return [...prev, nextItem];
            });
          } else if (msg.type === "chat_stream_delta" && msg.chatId === activeChatIdRef.current) {
            if (msg.done) {
              clearStreamBuffer();
            } else if (msg.delta) {
              streamBufferRef.current += msg.delta;
              if (!streamFlushTimerRef.current) {
                streamFlushTimerRef.current = setTimeout(() => {
                  streamFlushTimerRef.current = null;
                  setStreamingText(streamBufferRef.current);
                }, 80);
              }
            }
          } else if (msg.type === "image_upload_required" && msg.chatId === activeChatIdRef.current) {
            setPendingImageReq({
              chatId: msg.chatId,
              requestId: msg.requestId,
              prompt: msg.prompt,
              accept: msg.accept ?? "image/*",
            });
          } else if (msg.type === "ask_user_required" && msg.chatId === activeChatIdRef.current) {
            setQuestionReply("");
            setPendingQuestion({
              chatId: msg.chatId,
              requestId: msg.requestId,
              question: msg.question,
            });
          } else if (msg.type === "approval_required" && msg.chatId === activeChatIdRef.current) {
            setPendingApproval({
              chatId: msg.chatId,
              requestId: msg.requestId,
              stepId: msg.stepId,
              toolName: msg.toolName,
              args: msg.args,
              reason: msg.reason,
            });
          } else if (msg.type === "memory_saved") {
            void loadMemories();
          } else if (msg.type === "email_received") {
            setHasNewEmail(true);
            void loadEmails();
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

      ws.onerror = () => ws.close();
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (streamFlushTimerRef.current) clearTimeout(streamFlushTimerRef.current);
      wsRef.current?.close();
    };
  }, [status, loadBrowsers, loadMemories, loadEmails, clearStreamBuffer]);

  const openSettings = useCallback((tab: SettingsTab) => {
    setSettingsTab(tab);
    if (tab === "email") setHasNewEmail(false);
    setSettingsOpen(true);
  }, []);

  const handleOpenRefs = useCallback(() => openSettings("refs"), [openSettings]);
  const handleToggleApproval = useCallback(
    () => setApprovalMode((m) => (m === "auto" ? "ask_first" : "auto")),
    [],
  );

  async function handleLogout() {
    await apiFetch("/api/auth/logout", { method: "POST" });
    router.replace("/login");
  }

  function handleNewChat() {
    setActiveChatId(null);
    setMessages([]);
    setSteps([]);
    setActiveRunSteps([]);
    clearStreamBuffer();
    setError(null);
    setHistoryOpen(false);
  }

  async function handleSelectChat(chatId: string) {
    setActiveChatId(chatId);
    setError(null);
    setHistoryOpen(false);
    await loadChatDetails(chatId);
  }

  async function handleDeleteChat(chatId: string) {
    const res = await apiFetch(`/api/chats/${chatId}`, { method: "DELETE" });
    if (!res.ok) {
      setError(res.error ?? "Failed to delete chat");
      return;
    }
    setChats((prev) => prev.filter((c) => c.id !== chatId));
    if (activeChatId === chatId) handleNewChat();
  }

  const handleSendMessage = useCallback(
    async (
      content: string,
      imagesToSend: Array<{ fileName: string; mimeType: string; dataBase64: string }>,
    ): Promise<boolean> => {
      if (!content || sending) return false;

      setError(null);
      setSending(true);
      clearStreamBuffer();
      setActiveRunSteps([]);
      setPendingImageReq(null);
      setPendingQuestion(null);
      setPendingApproval(null);

      const browserMode = browserTarget === ALL_BROWSERS_VALUE ? "all" : "single";
      const browserId =
        browserTarget === ALL_BROWSERS_VALUE || browserTarget === NO_BROWSER_VALUE
          ? null
          : browserTarget;

      let chatId = activeChatIdRef.current;
      if (!chatId) {
        const createdRes = await apiFetch<{ chat: ChatDto }>("/api/chats", {
          method: "POST",
          body: JSON.stringify({ browserId, approvalMode }),
        });
        if (!createdRes.ok || !createdRes.data) {
          setError(createdRes.error ?? "Failed to start chat");
          setSending(false);
          return false;
        }
        chatId = createdRes.data.chat.id;
        activeChatIdRef.current = chatId;
        setActiveChatId(chatId);
        setChats((prev) => [createdRes.data!.chat, ...prev]);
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
          steps?: ToolStepItem[];
        }>(`/api/chats/${chatId}/messages`, {
          method: "POST",
          body: JSON.stringify({
            content,
            browserId,
            browserMode,
            approvalMode,
            ...(imagesToSend.length > 0 ? { images: imagesToSend } : {}),
          }),
        });

        if (!res.ok || !res.data) {
          setError(res.error ?? "Failed to get AI response");
          return true;
        }

        const returnedSteps = (res.data.steps ?? []).map((s) => ({
          ...s,
          status: (s.error ? "failed" : "completed") as "failed" | "completed",
        }));

        setMessages((prev) => [
          ...prev.filter((m) => m.id !== optimisticUser.id),
          ...(res.data!.userMessage ? [res.data!.userMessage] : [optimisticUser]),
          res.data!.assistantMessage,
        ]);
        clearStreamBuffer();

        if (returnedSteps.length > 0) {
          setSteps((prev) => [...prev, ...returnedSteps]);
        }
        setActiveRunSteps([]);

        setChats((prev) =>
          prev.map((c) => (c.id === chatId ? { ...c, title: res.data!.chatTitle } : c)),
        );
        return true;
      } finally {
        setSending(false);
        setStopping(false);
        clearStreamBuffer();
        setPendingImageReq(null);
        setPendingQuestion(null);
        setPendingApproval(null);
      }
    },
    [approvalMode, browserTarget, clearStreamBuffer, sending],
  );

  const handleStopRun = useCallback(async () => {
    const chatId = activeChatIdRef.current;
    if (!chatId || stopping) return;
    setStopping(true);
    try {
      await apiFetch(`/api/chats/${chatId}/stop`, { method: "POST" });
      setPendingImageReq(null);
      setPendingQuestion(null);
      setPendingApproval(null);
    } catch {
      // ignore
    }
  }, [stopping]);

  async function handleMidRunImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !pendingImageReq) return;
    setSubmittingImageResp(true);
    try {
      const { dataBase64 } = await fileToBase64(file);
      const res = await apiFetch(`/api/chats/${pendingImageReq.chatId}/image-response`, {
        method: "POST",
        body: JSON.stringify({
          requestId: pendingImageReq.requestId,
          skipped: false,
          fileName: file.name,
          mimeType: file.type || "image/png",
          dataBase64,
        }),
      });
      if (!res.ok) setError(res.error ?? "Failed to send image");
      else setPendingImageReq(null);
    } finally {
      setSubmittingImageResp(false);
      if (midRunImgInputRef.current) midRunImgInputRef.current.value = "";
    }
  }

  async function handleSkipMidRunImage() {
    if (!pendingImageReq) return;
    setSubmittingImageResp(true);
    try {
      await apiFetch(`/api/chats/${pendingImageReq.chatId}/image-response`, {
        method: "POST",
        body: JSON.stringify({ requestId: pendingImageReq.requestId, skipped: true }),
      });
      setPendingImageReq(null);
    } finally {
      setSubmittingImageResp(false);
    }
  }

  async function handleSendUserReply(skipped: boolean) {
    if (!pendingQuestion) return;
    setSubmittingQuestionResp(true);
    try {
      await apiFetch(`/api/chats/${pendingQuestion.chatId}/user-reply`, {
        method: "POST",
        body: JSON.stringify({
          requestId: pendingQuestion.requestId,
          skipped,
          answer: skipped ? "" : questionReply.trim(),
        }),
      });
      setPendingQuestion(null);
      setQuestionReply("");
    } finally {
      setSubmittingQuestionResp(false);
    }
  }

  async function handleApprovalDecision(approved: boolean) {
    if (!pendingApproval) return;
    setSubmittingApproval(true);
    try {
      await apiFetch(`/api/chats/${pendingApproval.chatId}/approval`, {
        method: "POST",
        body: JSON.stringify({ requestId: pendingApproval.requestId, approved }),
      });
      setPendingApproval(null);
    } finally {
      setSubmittingApproval(false);
    }
  }

  function handleExportChat() {
    if (messages.length === 0) return;
    const title = chats.find((c) => c.id === activeChatId)?.title || "chat-export";
    const lines: string[] = [`# ${title}`, ""];
    for (const m of messages) {
      lines.push(`## ${m.role === "user" ? "User" : "Assistant"}`, "", m.content, "");
    }
    const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.replace(/[^a-z0-9-_]+/gi, "-").toLowerCase()}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const { stepsByAssistantMsg, orphanSteps } = useMemo(() => {
    const map = new Map<string, ToolStepItem[]>();
    const orphans: ToolStepItem[] = [];
    const assistants = messages.filter((m) => m.role === "assistant");
    for (const step of steps) {
      const stepTime = step.createdAt ? new Date(step.createdAt).getTime() : 0;
      const owner = assistants.find((m) => new Date(m.createdAt).getTime() >= stepTime - 2000);
      if (owner) {
        const list = map.get(owner.id) ?? [];
        list.push(step);
        map.set(owner.id, list);
      } else {
        orphans.push(step);
      }
    }
    return { stepsByAssistantMsg: map, orphanSteps: orphans };
  }, [messages, steps]);

  if (status === "loading") {
    return (
      <main className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </main>
    );
  }

  const onlineBrowsers = browsers.filter((b) => !b.revokedAt && b.online);
  const activeRefCount = refFiles.filter((f) => f.inLibrary).length;
  const isLanding = messages.length === 0 && activeRunSteps.length === 0 && !sending;

  return (
    <div className="flex min-h-screen flex-col bg-background">
      {/* Ultra-clean 3-item top bar */}
      <header className="sticky top-0 z-20 flex items-center justify-between px-4 py-3 backdrop-blur-sm bg-background/85">
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setHistoryOpen(true)}
            className="text-muted-foreground hover:text-foreground"
          >
            <History className="h-4 w-4" />
            <span className="hidden sm:inline">History</span>
          </Button>
          {!isLanding && (
            <Button
              variant="ghost"
              size="icon"
              onClick={handleNewChat}
              title="New chat"
              className="text-muted-foreground hover:text-foreground"
            >
              <MessageSquarePlus className="h-4 w-4" />
            </Button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => openSettings("browsers")}
            className="inline-flex h-8 items-center gap-2 rounded-full border border-border bg-card px-3 text-xs font-medium transition-colors hover:bg-muted/60 cursor-pointer"
          >
            <span
              className={`h-2 w-2 rounded-full ${
                onlineBrowsers.length > 0 ? "bg-emerald-500" : "bg-muted-foreground/40"
              }`}
            />
            <span>
              {onlineBrowsers.length > 0 ? `${onlineBrowsers.length} online` : "Pair browser"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => openSettings(hasNewEmail ? "email" : "browsers")}
            title="Settings (Browsers, Email, .md Docs, Memory, Schedules)"
            className="relative inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted/60 cursor-pointer"
          >
            <Settings className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Settings</span>
            {hasNewEmail && <span className="h-2 w-2 rounded-full bg-emerald-500" />}
          </button>
        </div>
      </header>

      {error && (
        <div className="mx-auto w-full max-w-2xl px-4 pb-2">
          <div
            className="flex items-center justify-between rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2 text-xs text-destructive"
            role="alert"
          >
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)}>
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {isLanding ? (
        <main className="flex flex-1 flex-col items-center justify-center px-4 pb-20">
          <h1 className="mb-6 text-center text-2xl font-semibold tracking-tight text-foreground">
            What would you like to do?
          </h1>
          <PromptComposer
            centered
            sending={sending}
            stopping={stopping}
            browsers={browsers}
            browserTarget={browserTarget}
            onBrowserTargetChange={setBrowserTarget}
            approvalMode={approvalMode}
            onToggleApprovalMode={handleToggleApproval}
            activeRefCount={activeRefCount}
            onOpenRefs={handleOpenRefs}
            onSend={handleSendMessage}
            onStop={handleStopRun}
          />
          <div className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
            <span
              className={`h-1.5 w-1.5 rounded-full ${wsConnected ? "bg-emerald-500" : "bg-amber-500"}`}
            />
            <span>{wsConnected ? "Live" : "Reconnecting…"}</span>
            <span>·</span>
            <button
              type="button"
              onClick={() => openSettings("email")}
              className="hover:text-foreground cursor-pointer"
            >
              Inbox ({emails.length})
            </button>
            <span>·</span>
            <button
              type="button"
              onClick={() => openSettings("schedules")}
              className="hover:text-foreground cursor-pointer"
            >
              Schedules ({schedules.filter((s) => s.enabled).length})
            </button>
          </div>
        </main>
      ) : (
        <main className="flex flex-1 flex-col items-center">
          <div className="w-full max-w-3xl flex-1 space-y-6 px-4 pt-4 pb-8">
            {messages.map((msg) => (
              <ChatMessageRow
                key={msg.id}
                msg={msg}
                attachedSteps={msg.role === "assistant" ? stepsByAssistantMsg.get(msg.id) : undefined}
              />
            ))}

            {orphanSteps.length > 0 && <ToolCallGroup steps={orphanSteps} />}

            {activeRunSteps.length > 0 && (
              <ToolCallGroup steps={activeRunSteps} isRunning={sending} />
            )}

            {streamingText && (
              <div className="px-1">
                <Markdown content={streamingText} />
              </div>
            )}

            {pendingApproval && (
              <div className="rounded-2xl border border-amber-500/40 bg-amber-500/5 p-4">
                <div className="flex items-start gap-3">
                  <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wider text-amber-600">
                        Approval Required
                      </p>
                      <p className="mt-0.5 text-sm font-medium">
                        Run <span className="font-mono">{pendingApproval.toolName}</span>
                      </p>
                      {pendingApproval.reason && (
                        <p className="mt-0.5 text-xs text-muted-foreground">{pendingApproval.reason}</p>
                      )}
                      {Object.keys(pendingApproval.args).length > 0 && (
                        <pre className="mt-1.5 overflow-x-auto rounded-lg bg-muted/60 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                          {JSON.stringify(pendingApproval.args, null, 2)}
                        </pre>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => void handleApprovalDecision(true)} disabled={submittingApproval}>
                        <Check className="h-3.5 w-3.5" />
                        Approve
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => void handleApprovalDecision(false)} disabled={submittingApproval}>
                        <X className="h-3.5 w-3.5" />
                        Reject
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {pendingQuestion && (
              <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4">
                <div className="flex items-start gap-3">
                  <HelpCircle className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wider text-primary">
                        Agent Question
                      </p>
                      <p className="mt-0.5 text-sm">{pendingQuestion.question}</p>
                    </div>
                    <form
                      className="flex flex-wrap gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (questionReply.trim()) void handleSendUserReply(false);
                      }}
                    >
                      <Input
                        placeholder="Type your reply..."
                        value={questionReply}
                        onChange={(e) => setQuestionReply(e.target.value)}
                        className="flex-1"
                        autoFocus
                      />
                      <Button type="submit" size="sm" disabled={submittingQuestionResp || !questionReply.trim()}>
                        Reply
                      </Button>
                      <Button type="button" variant="outline" size="sm" onClick={() => void handleSendUserReply(true)} disabled={submittingQuestionResp}>
                        Skip
                      </Button>
                    </form>
                  </div>
                </div>
              </div>
            )}

            {pendingImageReq && (
              <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4">
                <div className="flex items-start gap-3">
                  <ImagePlus className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wider text-primary">
                        Image requested (optional)
                      </p>
                      <p className="mt-0.5 text-sm">{pendingImageReq.prompt}</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <input
                        ref={midRunImgInputRef}
                        type="file"
                        accept={pendingImageReq.accept}
                        className="hidden"
                        onChange={handleMidRunImageUpload}
                      />
                      <Button size="sm" onClick={() => midRunImgInputRef.current?.click()} disabled={submittingImageResp}>
                        <Upload className="h-3.5 w-3.5" />
                        {submittingImageResp ? "Uploading..." : "Upload Image"}
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => void handleSkipMidRunImage()} disabled={submittingImageResp}>
                        Skip (not required)
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {sending &&
              activeRunSteps.length === 0 &&
              !streamingText &&
              !pendingImageReq &&
              !pendingQuestion &&
              !pendingApproval && (
                <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                  <span>Thinking…</span>
                </div>
              )}
            <div ref={messagesEndRef} />
          </div>

          <div className="sticky bottom-0 flex w-full justify-center bg-gradient-to-t from-background via-background/95 to-transparent px-4 pt-4 pb-5">
            <PromptComposer
              centered={false}
              sending={sending}
              stopping={stopping}
              browsers={browsers}
              browserTarget={browserTarget}
              onBrowserTargetChange={setBrowserTarget}
              approvalMode={approvalMode}
              onToggleApprovalMode={handleToggleApproval}
              activeRefCount={activeRefCount}
              onOpenRefs={handleOpenRefs}
              onSend={handleSendMessage}
              onStop={handleStopRun}
            />
          </div>
        </main>
      )}

      {/* Slide-over Chat History Drawer */}
      {historyOpen && (
        <div
          className="fixed inset-0 z-40 flex bg-black/30 backdrop-blur-[1px]"
          onClick={() => setHistoryOpen(false)}
        >
          <aside
            className="flex h-full w-72 flex-col border-r border-border bg-card p-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between">
              <span className="text-sm font-semibold">Chats</span>
              <button
                type="button"
                onClick={() => setHistoryOpen(false)}
                className="rounded-md p-1 text-muted-foreground hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mb-3 flex gap-2">
              <Button size="sm" className="flex-1" onClick={handleNewChat}>
                <MessageSquarePlus className="h-3.5 w-3.5" />
                New Chat
              </Button>
              {messages.length > 0 && (
                <Button variant="outline" size="sm" onClick={handleExportChat} title="Export current chat as .md">
                  <Download className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
            <div className="flex-1 space-y-1 overflow-y-auto">
              {chats.length === 0 ? (
                <p className="py-8 text-center text-xs text-muted-foreground">No saved chats yet.</p>
              ) : (
                chats.map((chat) => (
                  <div
                    key={chat.id}
                    className={`group flex items-center justify-between gap-1 rounded-lg px-2.5 py-2 text-sm transition-colors ${
                      chat.id === activeChatId
                        ? "bg-primary/10 font-medium text-primary"
                        : "hover:bg-muted/60"
                    }`}
                  >
                    <button
                      type="button"
                      className="flex-1 truncate text-left cursor-pointer"
                      onClick={() => void handleSelectChat(chat.id)}
                    >
                      {chat.title}
                    </button>
                    <button
                      type="button"
                      title="Delete chat"
                      className="opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100 cursor-pointer"
                      onClick={() => void handleDeleteChat(chat.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </aside>
        </div>
      )}

      <SettingsModal
        open={settingsOpen}
        tab={settingsTab}
        onTabChange={setSettingsTab}
        onClose={() => setSettingsOpen(false)}
        browsers={browsers}
        loadingBrowsers={loadingBrowsers}
        onRefreshBrowsers={loadBrowsers}
        onBrowsersChange={setBrowsers}
        emails={emails}
        postalConfigured={postalConfigured}
        fromEmail={postalFromEmail}
        loadingEmails={loadingEmails}
        onRefreshEmails={loadEmails}
        onEmailsChange={setEmails}
        refFiles={refFiles}
        onRefFilesChange={setRefFiles}
        memories={memories}
        onMemoriesChange={setMemories}
        schedules={schedules}
        onSchedulesChange={setSchedules}
        onOpenChat={(chatId) => void handleSelectChat(chatId)}
        onLogout={handleLogout}
      />
    </div>
  );
}
