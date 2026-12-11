"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowUp,
  Brain,
  CalendarClock,
  Check,
  ChevronDown,
  Copy,
  Download,
  FileText,
  Globe,
  HelpCircle,
  History,
  ImagePlus,
  KeyRound,
  Layers,
  Loader2,
  LogOut,
  Mail,
  MessageSquarePlus,
  MonitorSmartphone,
  Pencil,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import type {
  BrowserDto,
  ChatDto,
  CreatePairingCodeResponse,
  EmailDto,
  MdFileDto,
  MemoryDto,
  ScheduledTaskDto,
  ServerToWebMessage,
} from "@agent/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Markdown } from "@/components/markdown";
import { ReferencesModal } from "@/components/references-modal";
import { ToolCallGroup, type ToolStepItem } from "@/components/tool-call-group";
import { EmailsModal, MemoriesModal, SchedulesModal } from "@/components/workspace-modals";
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

interface AttachedImage {
  fileName: string;
  mimeType: string;
  dataBase64: string;
  previewUrl: string;
}

function fileToBase64(file: File): Promise<{ dataBase64: string; previewUrl: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result ?? "");
      const idx = dataUrl.indexOf(",");
      resolve({
        dataBase64: idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl,
        previewUrl: dataUrl,
      });
    };
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

const ALL_BROWSERS_VALUE = "__all__";
const NO_BROWSER_VALUE = "__none__";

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
  const [wsConnected, setWsConnected] = useState(false);

  // Drawers / modals (keeps main page completely plain)
  const [historyOpen, setHistoryOpen] = useState(false);
  const [browsersOpen, setBrowsersOpen] = useState(false);
  const [refsOpen, setRefsOpen] = useState(false);
  const [emailsOpen, setEmailsOpen] = useState(false);
  const [memoriesOpen, setMemoriesOpen] = useState(false);
  const [schedulesOpen, setSchedulesOpen] = useState(false);

  // Reference .md, emails, memories, schedules state
  const [refFiles, setRefFiles] = useState<MdFileDto[]>([]);
  const [emails, setEmails] = useState<EmailDto[]>([]);
  const [postalConfigured, setPostalConfigured] = useState(false);
  const [postalFromEmail, setPostalFromEmail] = useState<string | null>(null);
  const [loadingEmails, setLoadingEmails] = useState(false);
  const [hasNewEmail, setHasNewEmail] = useState(false);
  const [memories, setMemories] = useState<MemoryDto[]>([]);
  const [schedules, setSchedules] = useState<ScheduledTaskDto[]>([]);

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
  const [steps, setSteps] = useState<ToolStepItem[]>([]);
  // Target can be a browser UUID, "__all__" (multi-browser mode), or "__none__"
  const [browserTarget, setBrowserTarget] = useState<string>(ALL_BROWSERS_VALUE);
  const [approvalMode, setApprovalMode] = useState<"auto" | "ask_first">("auto");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [activeRunSteps, setActiveRunSteps] = useState<ToolStepItem[]>([]);
  const [attachedImages, setAttachedImages] = useState<AttachedImage[]>([]);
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
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const attachImgInputRef = useRef<HTMLInputElement | null>(null);
  const midRunImgInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    activeChatIdRef.current = activeChatId;
  }, [activeChatId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, activeRunSteps, streamingText, pendingQuestion, pendingApproval, sending]);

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

  const loadChatDetails = useCallback(async (chatId: string) => {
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
    }
  }, []);

  const loadChats = useCallback(async () => {
    const res = await apiFetch<{ chats: ChatDto[] }>("/api/chats");
    if (res.ok && res.data) {
      setChats(res.data.chats);
    }
  }, []);

  const loadRefFiles = useCallback(async () => {
    const res = await apiFetch<{ files: MdFileDto[] }>("/api/files");
    if (res.ok && res.data) {
      setRefFiles(res.data.files);
    }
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
    if (res.ok && res.data) {
      setMemories(res.data.memories);
    }
  }, []);

  const loadSchedules = useCallback(async () => {
    const res = await apiFetch<{ schedules: ScheduledTaskDto[] }>("/api/schedules");
    if (res.ok && res.data) {
      setSchedules(res.data.schedules);
    }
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
              setStreamingText("");
            } else if (msg.delta) {
              setStreamingText((prev) => prev + msg.delta);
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
  }, [status, loadBrowsers, loadMemories, loadEmails]);

  async function handleLogout() {
    await apiFetch("/api/auth/logout", { method: "POST" });
    router.replace("/login");
  }

  function handleNewChat() {
    setActiveChatId(null);
    setMessages([]);
    setSteps([]);
    setActiveRunSteps([]);
    setError(null);
    setHistoryOpen(false);
    textareaRef.current?.focus();
  }

  async function handleSelectChat(chatId: string) {
    setActiveChatId(chatId);
    setError(null);
    setHistoryOpen(false);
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
      handleNewChat();
    }
  }

  async function handleSendMessage(e?: React.FormEvent) {
    e?.preventDefault();
    const content = draft.trim();
    if (!content || sending) return;

    setError(null);
    setSending(true);
    setDraft("");
    setStreamingText("");
    setActiveRunSteps([]);
    setPendingImageReq(null);
    setPendingQuestion(null);
    setPendingApproval(null);
    const imagesToSend = attachedImages.map(({ fileName, mimeType, dataBase64 }) => ({
      fileName,
      mimeType,
      dataBase64,
    }));
    setAttachedImages([]);

    const browserMode = browserTarget === ALL_BROWSERS_VALUE ? "all" : "single";
    const browserId =
      browserTarget === ALL_BROWSERS_VALUE || browserTarget === NO_BROWSER_VALUE
        ? null
        : browserTarget;

    let chatId = activeChatId;
    if (!chatId) {
      const createdRes = await apiFetch<{ chat: ChatDto }>("/api/chats", {
        method: "POST",
        body: JSON.stringify({ browserId, approvalMode }),
      });
      if (!createdRes.ok || !createdRes.data) {
        setError(createdRes.error ?? "Failed to start chat");
        setSending(false);
        setDraft(content);
        return;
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
        return;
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
      setStreamingText("");

      if (returnedSteps.length > 0) {
        setSteps((prev) => [...prev, ...returnedSteps]);
      }
      setActiveRunSteps([]);

      setChats((prev) =>
        prev.map((c) => (c.id === chatId ? { ...c, title: res.data!.chatTitle } : c)),
      );
    } finally {
      setSending(false);
      setStopping(false);
      setStreamingText("");
      setPendingImageReq(null);
      setPendingQuestion(null);
      setPendingApproval(null);
    }
  }

  async function handleStopRun() {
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
        body: JSON.stringify({
          requestId: pendingApproval.requestId,
          approved,
        }),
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
      lines.push(`## ${m.role === "user" ? "User" : "Assistant"}`);
      lines.push("");
      lines.push(m.content);
      lines.push("");
    }
    const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.replace(/[^a-z0-9-_]+/gi, "-").toLowerCase()}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleAttachPromptImages(e: React.ChangeEvent<HTMLInputElement>) {
    const selected = e.target.files;
    if (!selected || selected.length === 0) return;
    try {
      const added: AttachedImage[] = [];
      for (const file of Array.from(selected).slice(0, 5)) {
        const { dataBase64, previewUrl } = await fileToBase64(file);
        added.push({
          fileName: file.name,
          mimeType: file.type || "image/png",
          dataBase64,
          previewUrl,
        });
      }
      setAttachedImages((prev) => [...prev, ...added].slice(0, 5));
    } finally {
      if (attachImgInputRef.current) attachImgInputRef.current.value = "";
    }
  }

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
      if (!res.ok) {
        setError(res.error ?? "Failed to send image");
      } else {
        setPendingImageReq(null);
      }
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
        body: JSON.stringify({
          requestId: pendingImageReq.requestId,
          skipped: true,
        }),
      });
      setPendingImageReq(null);
    } finally {
      setSubmittingImageResp(false);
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
      <main className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </main>
    );
  }

  const activeBrowsers = browsers.filter((b) => !b.revokedAt);
  const onlineBrowsers = activeBrowsers.filter((b) => b.online);
  const revokedBrowsers = browsers.filter((b) => Boolean(b.revokedAt));
  const activeRefCount = refFiles.filter((f) => f.inLibrary).length;
  const isLanding = messages.length === 0 && activeRunSteps.length === 0 && !sending;

  // Map persisted steps to the assistant message immediately following them by timestamp
  const stepsByAssistantMsg = new Map<string, ToolStepItem[]>();
  const orphanSteps: ToolStepItem[] = [];
  const assistantMessages = messages.filter((m) => m.role === "assistant");
  for (const step of steps) {
    const stepTime = step.createdAt ? new Date(step.createdAt).getTime() : 0;
    const owner = assistantMessages.find((m) => new Date(m.createdAt).getTime() >= stepTime - 2000);
    if (owner) {
      const list = stepsByAssistantMsg.get(owner.id) ?? [];
      list.push(step);
      stepsByAssistantMsg.set(owner.id, list);
    } else {
      orphanSteps.push(step);
    }
  }

  const renderPromptBox = (centered: boolean) => (
    <form
      onSubmit={handleSendMessage}
      className={`w-full rounded-2xl border border-border bg-card shadow-sm transition-shadow focus-within:border-primary/40 focus-within:shadow-md ${
        centered ? "max-w-2xl" : "max-w-3xl"
      }`}
    >
      {attachedImages.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3.5 pt-3">
          {attachedImages.map((img, i) => (
            <div
              key={`${img.fileName}-${i}`}
              className="relative flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 py-1 pr-2 pl-1.5 text-xs"
            >
              <img src={img.previewUrl} alt={img.fileName} className="h-6 w-6 rounded object-cover" />
              <span className="max-w-32 truncate">{img.fileName}</span>
              <button
                type="button"
                onClick={() => setAttachedImages((prev) => prev.filter((_, idx) => idx !== i))}
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      <textarea
        ref={textareaRef}
        rows={centered ? 3 : 2}
        placeholder={
          browserTarget === ALL_BROWSERS_VALUE
            ? onlineBrowsers.length > 0
              ? `Prompt across ${onlineBrowsers.length} online ${onlineBrowsers.length === 1 ? "browser" : "browsers"}...`
              : "Pair a browser or ask anything..."
            : browserTarget === NO_BROWSER_VALUE
              ? "Ask anything (chat only)..."
              : `Prompt ${activeBrowsers.find((b) => b.id === browserTarget)?.name ?? "browser"}...`
        }
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void handleSendMessage();
          }
        }}
        disabled={sending}
        className="w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-60"
      />

      <div className="flex items-center justify-between gap-2 px-3 pb-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative inline-flex items-center">
            <span className="pointer-events-none absolute left-2.5 text-muted-foreground">
              {browserTarget === ALL_BROWSERS_VALUE ? (
                <Layers className="h-3.5 w-3.5 text-primary" />
              ) : browserTarget === NO_BROWSER_VALUE ? (
                <Globe className="h-3.5 w-3.5" />
              ) : (
                <MonitorSmartphone className="h-3.5 w-3.5 text-emerald-600" />
              )}
            </span>
            <select
              aria-label="Select target browser"
              value={browserTarget}
              onChange={(e) => setBrowserTarget(e.target.value)}
              disabled={sending}
              className="h-8 appearance-none rounded-lg border border-border/80 bg-muted/40 py-1 pr-7 pl-8 text-xs font-medium text-foreground transition-colors hover:bg-muted focus:border-primary/40 focus:outline-none"
            >
              <option value={ALL_BROWSERS_VALUE}>
                All online browsers ({onlineBrowsers.length})
              </option>
              {activeBrowsers.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} {b.online ? "● Online" : "○ Offline"}
                </option>
              ))}
              <option value={NO_BROWSER_VALUE}>Chat only (no browser)</option>
            </select>
            <ChevronDown className="pointer-events-none absolute right-2 h-3.5 w-3.5 text-muted-foreground" />
          </div>

          <button
            type="button"
            onClick={() => setRefsOpen(true)}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
              activeRefCount > 0
                ? "border-primary/30 bg-primary/10 text-primary hover:bg-primary/15"
                : "border-border/80 bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            <span>{activeRefCount > 0 ? `${activeRefCount} .md ${activeRefCount === 1 ? "ref" : "refs"}` : "Add .md"}</span>
          </button>

          <input
            ref={attachImgInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={handleAttachPromptImages}
          />
          <button
            type="button"
            onClick={() => attachImgInputRef.current?.click()}
            disabled={sending}
            title="Attach image for upload"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border/80 bg-muted/40 px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            <ImagePlus className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Image</span>
          </button>

          <button
            type="button"
            onClick={() => setApprovalMode((m) => (m === "auto" ? "ask_first" : "auto"))}
            disabled={sending}
            title={
              approvalMode === "ask_first"
                ? "Ask First: asks your approval before clicking, typing, uploading, or emailing"
                : "Auto: runs actions without pausing for approval"
            }
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:opacity-50 ${
              approvalMode === "ask_first"
                ? "border-amber-500/40 bg-amber-500/10 text-amber-600 hover:bg-amber-500/15"
                : "border-border/80 bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
          >
            {approvalMode === "ask_first" ? (
              <ShieldAlert className="h-3.5 w-3.5" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">
              {approvalMode === "ask_first" ? "Ask First" : "Auto"}
            </span>
          </button>
        </div>

        {sending ? (
          <button
            type="button"
            onClick={() => void handleStopRun()}
            disabled={stopping}
            title="Stop agent"
            aria-label="Stop agent"
            className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-destructive text-destructive-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {stopping ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Square className="h-3.5 w-3.5 fill-current" />}
          </button>
        ) : (
          <button
            type="submit"
            disabled={!draft.trim()}
            aria-label="Send prompt"
            className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-35"
          >
            <ArrowUp className="h-4 w-4" />
          </button>
        )}
      </div>
    </form>
  );

  return (
    <div className="flex min-h-screen flex-col bg-background">
      {/* Minimal top bar */}
      <header className="sticky top-0 z-20 flex items-center justify-between px-4 py-3 backdrop-blur-sm bg-background/80">
        <div className="flex items-center gap-1.5">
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
            <>
              <Button
                variant="ghost"
                size="sm"
                onClick={handleNewChat}
                className="text-muted-foreground hover:text-foreground"
              >
                <MessageSquarePlus className="h-4 w-4" />
                <span className="hidden sm:inline">New</span>
              </Button>
              {messages.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleExportChat}
                  title="Export chat as Markdown"
                  className="text-muted-foreground hover:text-foreground"
                >
                  <Download className="h-4 w-4" />
                </Button>
              )}
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setHasNewEmail(false);
              setEmailsOpen(true);
            }}
            title="Postal Email Inbox"
            className="relative text-muted-foreground hover:text-foreground"
          >
            <Mail className="h-4 w-4" />
            {hasNewEmail && (
              <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-emerald-500" />
            )}
          </Button>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => setMemoriesOpen(true)}
            title="Long-term Memories"
            className="text-muted-foreground hover:text-foreground"
          >
            <Brain className="h-4 w-4" />
          </Button>

          <Button
            variant="ghost"
            size="sm"
            onClick={() => setSchedulesOpen(true)}
            title="Scheduled Automations"
            className="text-muted-foreground hover:text-foreground"
          >
            <CalendarClock className="h-4 w-4" />
          </Button>

          <button
            type="button"
            onClick={() => setBrowsersOpen(true)}
            className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 text-xs font-medium transition-colors hover:bg-muted/60"
          >
            <span
              className={`h-2 w-2 rounded-full ${
                onlineBrowsers.length > 0 ? "bg-emerald-500" : "bg-muted-foreground/40"
              }`}
            />
            <span>
              {onlineBrowsers.length > 0
                ? `${onlineBrowsers.length} ${onlineBrowsers.length === 1 ? "browser" : "browsers"} online`
                : "Pair browser"}
            </span>
          </button>

          <Button
            variant="ghost"
            size="sm"
            onClick={handleLogout}
            title="Sign out"
            className="text-muted-foreground hover:text-foreground"
          >
            <LogOut className="h-4 w-4" />
          </Button>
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

      {/* Plain centered landing OR clean conversation */}
      {isLanding ? (
        <main className="flex flex-1 flex-col items-center justify-center px-4 pb-20">
          <h1 className="mb-6 text-center text-2xl font-semibold tracking-tight text-foreground">
            What would you like to do?
          </h1>
          {renderPromptBox(true)}
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-xs text-muted-foreground">
            <span>{wsConnected ? "Connected" : "Reconnecting…"}</span>
            <span>·</span>
            <button
              type="button"
              onClick={() => setBrowsersOpen(true)}
              className="underline underline-offset-2 hover:text-foreground"
            >
              Manage paired browsers
            </button>
          </div>
        </main>
      ) : (
        <main className="flex flex-1 flex-col items-center">
          <div className="w-full max-w-3xl flex-1 space-y-6 px-4 pt-4 pb-8">
            {messages.map((msg) => {
              const attachedSteps = msg.role === "assistant" ? (stepsByAssistantMsg.get(msg.id) ?? []) : [];
              return (
                <div key={msg.id} className="space-y-2">
                  {msg.role === "user" ? (
                    <div className="flex justify-end">
                      <div className="max-w-[82%] rounded-2xl bg-primary px-4 py-2.5 text-sm text-primary-foreground">
                        <p className="whitespace-pre-wrap">{msg.content}</p>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {attachedSteps.length > 0 && <ToolCallGroup steps={attachedSteps} />}
                      <div className="px-1">
                        <Markdown content={msg.content} />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {orphanSteps.length > 0 && <ToolCallGroup steps={orphanSteps} />}

            {activeRunSteps.length > 0 && (
              <ToolCallGroup steps={activeRunSteps} isRunning={sending} defaultExpanded />
            )}

            {streamingText && (
              <div className="px-1">
                <Markdown content={streamingText} />
              </div>
            )}

            {pendingApproval && (
              <div className="rounded-2xl border border-amber-500/40 bg-amber-500/5 p-4 shadow-xs">
                <div className="flex items-start gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600">
                    <ShieldAlert className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wider text-amber-600">
                        Approval Required
                      </p>
                      <p className="mt-0.5 text-sm font-medium text-foreground">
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
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        onClick={() => void handleApprovalDecision(true)}
                        disabled={submittingApproval}
                      >
                        <Check className="h-3.5 w-3.5" />
                        Approve
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void handleApprovalDecision(false)}
                        disabled={submittingApproval}
                      >
                        <X className="h-3.5 w-3.5" />
                        Reject
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {pendingQuestion && (
              <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4 shadow-xs">
                <div className="flex items-start gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
                    <HelpCircle className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-2.5">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wider text-primary">
                        Agent Question
                      </p>
                      <p className="mt-0.5 text-sm text-foreground">{pendingQuestion.question}</p>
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
                      <Button
                        type="submit"
                        size="sm"
                        disabled={submittingQuestionResp || !questionReply.trim()}
                      >
                        Reply
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void handleSendUserReply(true)}
                        disabled={submittingQuestionResp}
                      >
                        Skip
                      </Button>
                    </form>
                  </div>
                </div>
              </div>
            )}

            {pendingImageReq && (
              <div className="rounded-2xl border border-primary/30 bg-primary/5 p-4 shadow-xs">
                <div className="flex items-start gap-3">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
                    <ImagePlus className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-3">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wider text-primary">
                        Image requested (optional)
                      </p>
                      <p className="mt-0.5 text-sm text-foreground">{pendingImageReq.prompt}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        ref={midRunImgInputRef}
                        type="file"
                        accept={pendingImageReq.accept}
                        className="hidden"
                        onChange={handleMidRunImageUpload}
                      />
                      <Button
                        size="sm"
                        onClick={() => midRunImgInputRef.current?.click()}
                        disabled={submittingImageResp}
                      >
                        <Upload className="h-3.5 w-3.5" />
                        {submittingImageResp ? "Uploading..." : "Upload Image"}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void handleSkipMidRunImage()}
                        disabled={submittingImageResp}
                      >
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
            {renderPromptBox(false)}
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
            <Button size="sm" className="mb-3 w-full" onClick={handleNewChat}>
              <MessageSquarePlus className="h-4 w-4" />
              New Chat
            </Button>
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
        </div>
      )}

      <ReferencesModal
        open={refsOpen}
        files={refFiles}
        onClose={() => setRefsOpen(false)}
        onChange={setRefFiles}
      />

      <EmailsModal
        open={emailsOpen}
        emails={emails}
        postalConfigured={postalConfigured}
        fromEmail={postalFromEmail}
        loading={loadingEmails}
        onClose={() => setEmailsOpen(false)}
        onRefresh={loadEmails}
        onChange={setEmails}
      />

      <MemoriesModal
        open={memoriesOpen}
        memories={memories}
        onClose={() => setMemoriesOpen(false)}
        onChange={setMemories}
      />

      <SchedulesModal
        open={schedulesOpen}
        schedules={schedules}
        browsers={browsers}
        onClose={() => setSchedulesOpen(false)}
        onChange={setSchedules}
        onOpenChat={(chatId) => void handleSelectChat(chatId)}
      />

      {/* Browsers & Pairing Modal */}
      {browsersOpen && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs"
          onClick={() => setBrowsersOpen(false)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border px-5 py-4">
              <div className="flex items-center gap-2">
                <MonitorSmartphone className="h-4 w-4 text-primary" />
                <h2 className="text-sm font-semibold">Paired Chrome Browsers</h2>
              </div>
              <div className="flex items-center gap-1">
                <Button variant="ghost" size="sm" onClick={loadBrowsers} disabled={loadingBrowsers}>
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingBrowsers ? "animate-spin" : ""}`} />
                </Button>
                <button
                  type="button"
                  onClick={() => setBrowsersOpen(false)}
                  className="rounded-md p-1 text-muted-foreground hover:bg-muted"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="space-y-4 overflow-y-auto p-5">
              <div className="rounded-xl border border-border bg-muted/30 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-medium">
                    <KeyRound className="h-4 w-4 text-primary" />
                    <span>Add another Chrome browser</span>
                  </div>
                  <Button size="sm" onClick={handleGeneratePairCode} disabled={generatingCode}>
                    {generatingCode ? "Generating..." : "Generate Code"}
                  </Button>
                </div>

                {pairCode && (
                  <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2.5">
                    <div>
                      <p className="font-mono text-lg font-bold tracking-widest">{pairCode.code}</p>
                      <p className="text-[11px] text-muted-foreground">
                        Expires at {new Date(pairCode.expiresAt).toLocaleTimeString()}
                      </p>
                    </div>
                    <Button variant="outline" size="sm" onClick={handleCopyCode}>
                      {copiedCode ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {copiedCode ? "Copied" : "Copy"}
                    </Button>
                  </div>
                )}
              </div>

              <div className="space-y-2">
                {activeBrowsers.length === 0 ? (
                  <p className="py-6 text-center text-xs text-muted-foreground">
                    No paired browsers yet. Generate a code above and paste it in the Chrome extension popup.
                  </p>
                ) : (
                  activeBrowsers.map((browser) => (
                    <div
                      key={browser.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border px-3.5 py-2.5"
                    >
                      <div className="flex items-center gap-2.5">
                        {browser.online ? (
                          <Wifi className="h-4 w-4 text-emerald-600" />
                        ) : (
                          <WifiOff className="h-4 w-4 text-muted-foreground" />
                        )}
                        <div>
                          {editingId === browser.id ? (
                            <form
                              className="flex items-center gap-1.5"
                              onSubmit={(e) => {
                                e.preventDefault();
                                void handleRename(browser.id);
                              }}
                            >
                              <Input
                                value={editingName}
                                onChange={(e) => setEditingName(e.target.value)}
                                className="h-7 w-40 text-xs"
                                autoFocus
                              />
                              <Button type="submit" size="sm" className="h-7 px-2 text-xs">
                                Save
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 px-2 text-xs"
                                onClick={() => setEditingId(null)}
                              >
                                Cancel
                              </Button>
                            </form>
                          ) : (
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium">{browser.name}</span>
                              <Badge variant={browser.online ? "success" : "secondary"}>
                                {browser.online ? "Online" : "Offline"}
                              </Badge>
                            </div>
                          )}
                          <p className="text-[11px] text-muted-foreground">
                            {browser.online ? "Active now" : `Last seen ${formatRelativeTime(browser.lastSeenAt)}`}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setEditingId(browser.id);
                            setEditingName(browser.name);
                          }}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => handleRevoke(browser.id)}>
                          <Trash2 className="h-3.5 w-3.5 text-destructive" />
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {revokedBrowsers.length > 0 && (
                <div className="border-t border-border pt-3">
                  <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                    Revoked
                  </p>
                  <div className="space-y-1">
                    {revokedBrowsers.map((b) => (
                      <div
                        key={b.id}
                        className="flex items-center justify-between rounded-lg bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
                      >
                        <span>{b.name}</span>
                        <span>Revoked</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
