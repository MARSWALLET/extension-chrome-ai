"use client";

import { useRef, useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Brain,
  CalendarClock,
  Check,
  Copy,
  FileText,
  KeyRound,
  LogOut,
  Mail,
  MonitorSmartphone,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Send,
  Settings,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import type {
  BrowserDto,
  CreatePairingCodeResponse,
  EmailDto,
  MdFileDto,
  MemoryDto,
  ScheduledTaskDto,
} from "@agent/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiFetch, getApiUrl } from "@/lib/api";

export type SettingsTab = "browsers" | "email" | "refs" | "memories" | "schedules";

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

export function SettingsModal({
  open,
  tab,
  onTabChange,
  onClose,
  browsers,
  loadingBrowsers,
  onRefreshBrowsers,
  onBrowsersChange,
  emails,
  postalConfigured,
  fromEmail,
  loadingEmails,
  onRefreshEmails,
  onEmailsChange,
  refFiles,
  onRefFilesChange,
  memories,
  onMemoriesChange,
  schedules,
  onSchedulesChange,
  onOpenChat,
  onLogout,
}: {
  open: boolean;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onClose: () => void;
  browsers: BrowserDto[];
  loadingBrowsers: boolean;
  onRefreshBrowsers: () => Promise<void>;
  onBrowsersChange: (next: BrowserDto[]) => void;
  emails: EmailDto[];
  postalConfigured: boolean;
  fromEmail: string | null;
  loadingEmails: boolean;
  onRefreshEmails: () => Promise<void>;
  onEmailsChange: (next: EmailDto[]) => void;
  refFiles: MdFileDto[];
  onRefFilesChange: (next: MdFileDto[]) => void;
  memories: MemoryDto[];
  onMemoriesChange: (next: MemoryDto[]) => void;
  schedules: ScheduledTaskDto[];
  onSchedulesChange: (next: ScheduledTaskDto[]) => void;
  onOpenChat: (chatId: string) => void;
  onLogout: () => Promise<void>;
}) {
  // Browsers local state
  const [pairCode, setPairCode] = useState<CreatePairingCodeResponse | null>(null);
  const [generatingCode, setGeneratingCode] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [editingBrowserId, setEditingBrowserId] = useState<string | null>(null);
  const [editingBrowserName, setEditingBrowserName] = useState("");

  // Email local state
  const [composingEmail, setComposingEmail] = useState(false);
  const [selectedEmailId, setSelectedEmailId] = useState<string | null>(null);
  const [emailTo, setEmailTo] = useState("");
  const [emailSubject, setEmailSubject] = useState("");
  const [emailBody, setEmailBody] = useState("");
  const [sendingEmail, setSendingEmail] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  // Refs (.md) local state
  const mdInputRef = useRef<HTMLInputElement | null>(null);
  const [creatingMd, setCreatingMd] = useState(false);
  const [editingMdId, setEditingMdId] = useState<string | null>(null);
  const [mdName, setMdName] = useState("");
  const [mdContent, setMdContent] = useState("");
  const [savingMd, setSavingMd] = useState(false);

  // Memory local state
  const [memoryDraft, setMemoryDraft] = useState("");
  const [savingMemory, setSavingMemory] = useState(false);

  // Schedules local state
  const [creatingSchedule, setCreatingSchedule] = useState(false);
  const [schedName, setSchedName] = useState("");
  const [schedPrompt, setSchedPrompt] = useState("");
  const [schedInterval, setSchedInterval] = useState(60);
  const [schedBrowserId, setSchedBrowserId] = useState("__all__");
  const [savingSched, setSavingSched] = useState(false);

  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const activeBrowsers = browsers.filter((b) => !b.revokedAt);
  const revokedBrowsers = browsers.filter((b) => Boolean(b.revokedAt));
  const webhookUrl = `${getApiUrl().replace(/\/$/, "")}/api/webhooks/postal`;
  const selectedEmail = emails.find((e) => e.id === selectedEmailId) ?? null;
  const isMdEditorOpen = creatingMd || editingMdId !== null;

  const tabs: Array<{ id: SettingsTab; label: string; icon: typeof MonitorSmartphone; count?: number }> = [
    { id: "browsers", label: "Browsers", icon: MonitorSmartphone, count: activeBrowsers.filter((b) => b.online).length },
    { id: "email", label: "Email", icon: Mail, count: emails.length },
    { id: "refs", label: ".md Docs", icon: FileText, count: refFiles.filter((f) => f.inLibrary).length },
    { id: "memories", label: "Memory", icon: Brain, count: memories.length },
    { id: "schedules", label: "Schedules", icon: CalendarClock, count: schedules.filter((s) => s.enabled).length },
  ];

  // --- Browser actions ---
  async function handleGeneratePairCode() {
    setError(null);
    setGeneratingCode(true);
    try {
      const res = await apiFetch<CreatePairingCodeResponse>("/api/browsers/pair-code", { method: "POST" });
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

  async function handleRenameBrowser(id: string) {
    const trimmed = editingBrowserName.trim();
    if (!trimmed) return;
    const res = await apiFetch<{ browser: BrowserDto }>(`/api/browsers/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ name: trimmed }),
    });
    if (!res.ok || !res.data) {
      setError(res.error ?? "Failed to rename browser");
      return;
    }
    onBrowsersChange(browsers.map((b) => (b.id === id ? res.data!.browser : b)));
    setEditingBrowserId(null);
    setEditingBrowserName("");
  }

  async function handleRevokeBrowser(id: string) {
    const res = await apiFetch<{ browser: BrowserDto }>(`/api/browsers/${id}/revoke`, { method: "POST" });
    if (!res.ok || !res.data) {
      setError(res.error ?? "Failed to revoke browser");
      return;
    }
    onBrowsersChange(browsers.map((b) => (b.id === id ? res.data!.browser : b)));
  }

  // --- Email actions ---
  async function handleSendEmail(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSendingEmail(true);
    try {
      const res = await apiFetch<{ email: EmailDto }>("/api/emails/send", {
        method: "POST",
        body: JSON.stringify({ to: emailTo, subject: emailSubject, body: emailBody }),
      });
      if (!res.ok || !res.data) {
        setError(res.error ?? "Failed to send email");
        return;
      }
      onEmailsChange([res.data.email, ...emails]);
      setComposingEmail(false);
      setEmailTo("");
      setEmailSubject("");
      setEmailBody("");
    } finally {
      setSendingEmail(false);
    }
  }

  async function handleDeleteEmail(id: string) {
    setError(null);
    const res = await apiFetch(`/api/emails/${id}`, { method: "DELETE" });
    if (!res.ok) {
      setError(res.error ?? "Failed to delete email");
      return;
    }
    onEmailsChange(emails.filter((e) => e.id !== id));
    if (selectedEmailId === id) setSelectedEmailId(null);
  }

  async function handleClearAllEmails() {
    setError(null);
    const res = await apiFetch("/api/emails", { method: "DELETE" });
    if (!res.ok) {
      setError(res.error ?? "Failed to clear emails");
      return;
    }
    onEmailsChange([]);
    setSelectedEmailId(null);
  }

  // --- MD Refs actions ---
  async function handleUploadMdFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const selected = e.target.files;
    if (!selected || selected.length === 0) return;
    setError(null);
    setSavingMd(true);
    try {
      let next = [...refFiles];
      for (const f of Array.from(selected)) {
        const text = await f.text();
        const res = await apiFetch<{ file: MdFileDto }>("/api/files", {
          method: "POST",
          body: JSON.stringify({ name: f.name, content: text, inLibrary: true }),
        });
        if (!res.ok || !res.data) {
          setError(res.error ?? `Failed to upload ${f.name}`);
          break;
        }
        next = [res.data.file, ...next];
      }
      onRefFilesChange(next);
    } finally {
      setSavingMd(false);
      if (mdInputRef.current) mdInputRef.current.value = "";
    }
  }

  async function handleSaveMd(e: React.FormEvent) {
    e.preventDefault();
    if (!mdName.trim()) {
      setError("Filename is required");
      return;
    }
    setError(null);
    setSavingMd(true);
    try {
      if (editingMdId) {
        const res = await apiFetch<{ file: MdFileDto }>(`/api/files/${editingMdId}`, {
          method: "PATCH",
          body: JSON.stringify({ name: mdName.trim(), content: mdContent }),
        });
        if (!res.ok || !res.data) {
          setError(res.error ?? "Failed to update file");
          return;
        }
        onRefFilesChange(refFiles.map((f) => (f.id === editingMdId ? res.data!.file : f)));
      } else {
        const res = await apiFetch<{ file: MdFileDto }>("/api/files", {
          method: "POST",
          body: JSON.stringify({ name: mdName.trim(), content: mdContent, inLibrary: true }),
        });
        if (!res.ok || !res.data) {
          setError(res.error ?? "Failed to create file");
          return;
        }
        onRefFilesChange([res.data.file, ...refFiles]);
      }
      setCreatingMd(false);
      setEditingMdId(null);
      setMdName("");
      setMdContent("");
    } finally {
      setSavingMd(false);
    }
  }

  async function handleToggleMd(file: MdFileDto) {
    const res = await apiFetch<{ file: MdFileDto }>(`/api/files/${file.id}`, {
      method: "PATCH",
      body: JSON.stringify({ inLibrary: !file.inLibrary }),
    });
    if (res.ok && res.data) {
      onRefFilesChange(refFiles.map((f) => (f.id === file.id ? res.data!.file : f)));
    }
  }

  async function handleDeleteMd(id: string) {
    const res = await apiFetch(`/api/files/${id}`, { method: "DELETE" });
    if (res.ok) {
      onRefFilesChange(refFiles.filter((f) => f.id !== id));
    }
  }

  // --- Memory actions ---
  async function handleAddMemory(e: React.FormEvent) {
    e.preventDefault();
    if (!memoryDraft.trim()) return;
    setSavingMemory(true);
    try {
      const res = await apiFetch<{ memory: MemoryDto }>("/api/memories", {
        method: "POST",
        body: JSON.stringify({ content: memoryDraft.trim() }),
      });
      if (!res.ok || !res.data) {
        setError(res.error ?? "Failed to save memory");
        return;
      }
      onMemoriesChange([res.data.memory, ...memories]);
      setMemoryDraft("");
    } finally {
      setSavingMemory(false);
    }
  }

  async function handleDeleteMemory(id: string) {
    const res = await apiFetch(`/api/memories/${id}`, { method: "DELETE" });
    if (res.ok) {
      onMemoriesChange(memories.filter((m) => m.id !== id));
    }
  }

  // --- Schedule actions ---
  async function handleCreateSchedule(e: React.FormEvent) {
    e.preventDefault();
    setSavingSched(true);
    try {
      const res = await apiFetch<{ schedule: ScheduledTaskDto }>("/api/schedules", {
        method: "POST",
        body: JSON.stringify({
          name: schedName,
          prompt: schedPrompt,
          intervalMinutes: schedInterval,
          browserMode: schedBrowserId === "__all__" ? "all" : "single",
          browserId: schedBrowserId === "__all__" ? null : schedBrowserId,
          enabled: true,
        }),
      });
      if (!res.ok || !res.data) {
        setError(res.error ?? "Failed to create schedule");
        return;
      }
      onSchedulesChange([res.data.schedule, ...schedules]);
      setCreatingSchedule(false);
      setSchedName("");
      setSchedPrompt("");
      setSchedInterval(60);
    } finally {
      setSavingSched(false);
    }
  }

  async function handleToggleSchedule(task: ScheduledTaskDto) {
    const res = await apiFetch<{ schedule: ScheduledTaskDto }>(`/api/schedules/${task.id}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled: !task.enabled }),
    });
    if (res.ok && res.data) {
      onSchedulesChange(schedules.map((s) => (s.id === task.id ? res.data!.schedule : s)));
    }
  }

  async function handleRunScheduleNow(task: ScheduledTaskDto) {
    await apiFetch(`/api/schedules/${task.id}/run`, { method: "POST" });
    onSchedulesChange(schedules.map((s) => (s.id === task.id ? { ...s, lastStatus: "running" } : s)));
  }

  async function handleDeleteSchedule(id: string) {
    const res = await apiFetch(`/api/schedules/${id}`, { method: "DELETE" });
    if (res.ok) {
      onSchedulesChange(schedules.filter((s) => s.id !== id));
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-semibold">Workspace & Settings</h2>
          </div>
          <div className="flex items-center gap-1.5">
            <Button variant="ghost" size="sm" onClick={() => void onLogout()} className="text-muted-foreground">
              <LogOut className="h-3.5 w-3.5" />
              Sign out
            </Button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto border-b border-border bg-muted/25 px-4 py-2">
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setError(null);
                  onTabChange(t.id);
                }}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? "bg-background text-foreground shadow-xs border border-border/80"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{t.label}</span>
                {t.count !== undefined && t.count > 0 && (
                  <span className="rounded-full bg-muted px-1.5 py-0.2 text-[10px] font-semibold">
                    {t.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {error && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}

          {/* BROWSERS TAB */}
          {tab === "browsers" && (
            <div className="space-y-4">
              <div className="rounded-xl border border-border bg-muted/30 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-medium">
                    <KeyRound className="h-4 w-4 text-primary" />
                    <span>Pair a Chrome browser</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button variant="ghost" size="sm" onClick={() => void onRefreshBrowsers()} disabled={loadingBrowsers}>
                      <RefreshCw className={`h-3.5 w-3.5 ${loadingBrowsers ? "animate-spin" : ""}`} />
                    </Button>
                    <Button size="sm" onClick={() => void handleGeneratePairCode()} disabled={generatingCode}>
                      {generatingCode ? "Generating..." : "Generate Code"}
                    </Button>
                  </div>
                </div>
                {pairCode && (
                  <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2">
                    <div>
                      <p className="font-mono text-lg font-bold tracking-widest">{pairCode.code}</p>
                      <p className="text-[11px] text-muted-foreground">
                        Expires at {new Date(pairCode.expiresAt).toLocaleTimeString()}
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={async () => {
                        await navigator.clipboard.writeText(pairCode.code);
                        setCopiedCode(true);
                        setTimeout(() => setCopiedCode(false), 2000);
                      }}
                    >
                      {copiedCode ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                      {copiedCode ? "Copied" : "Copy"}
                    </Button>
                  </div>
                )}
              </div>

              <div className="space-y-2">
                {activeBrowsers.length === 0 ? (
                  <p className="py-6 text-center text-xs text-muted-foreground">
                    No paired browsers yet. Generate a code above and paste it into the Chrome extension.
                  </p>
                ) : (
                  activeBrowsers.map((b) => (
                    <div
                      key={b.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border px-3.5 py-2.5"
                    >
                      <div className="flex items-center gap-2.5">
                        {b.online ? (
                          <Wifi className="h-4 w-4 text-emerald-600" />
                        ) : (
                          <WifiOff className="h-4 w-4 text-muted-foreground" />
                        )}
                        <div>
                          {editingBrowserId === b.id ? (
                            <form
                              className="flex items-center gap-1.5"
                              onSubmit={(e) => {
                                e.preventDefault();
                                void handleRenameBrowser(b.id);
                              }}
                            >
                              <Input
                                value={editingBrowserName}
                                onChange={(e) => setEditingBrowserName(e.target.value)}
                                className="h-7 w-40 text-xs"
                                autoFocus
                              />
                              <Button type="submit" size="sm">
                                Save
                              </Button>
                              <Button type="button" variant="ghost" size="sm" onClick={() => setEditingBrowserId(null)}>
                                Cancel
                              </Button>
                            </form>
                          ) : (
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium">{b.name}</span>
                              <Badge variant={b.online ? "success" : "secondary"}>
                                {b.online ? "Online" : "Offline"}
                              </Badge>
                            </div>
                          )}
                          <p className="text-[11px] text-muted-foreground">
                            {b.online ? "Active now" : `Last seen ${formatRelativeTime(b.lastSeenAt)}`}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => {
                            setEditingBrowserId(b.id);
                            setEditingBrowserName(b.name);
                          }}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button variant="ghost" size="icon" onClick={() => void handleRevokeBrowser(b.id)}>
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
                      <div key={b.id} className="flex items-center justify-between rounded-lg bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
                        <span>{b.name}</span>
                        <span>Revoked</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* EMAIL TAB */}
          {tab === "email" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3.5 py-2.5 text-xs">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">Postal Webhook URL</span>
                    <Badge variant={postalConfigured ? "success" : "secondary"}>
                      {postalConfigured ? fromEmail ?? "Connected" : "Webhook Only"}
                    </Badge>
                  </div>
                  <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{webhookUrl}</p>
                </div>
                <div className="flex items-center gap-1">
                  <Button variant="ghost" size="icon" onClick={() => void onRefreshEmails()} disabled={loadingEmails}>
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingEmails ? "animate-spin" : ""}`} />
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      await navigator.clipboard.writeText(webhookUrl);
                      setCopiedWebhook(true);
                      setTimeout(() => setCopiedWebhook(false), 2000);
                    }}
                  >
                    {copiedWebhook ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedWebhook ? "Copied" : "Copy"}
                  </Button>
                </div>
              </div>

              {composingEmail ? (
                <form onSubmit={handleSendEmail} className="space-y-3 rounded-xl border border-border p-4">
                  <Input placeholder="To (e.g. user@example.com)" value={emailTo} onChange={(e) => setEmailTo(e.target.value)} required />
                  <Input placeholder="Subject" value={emailSubject} onChange={(e) => setEmailSubject(e.target.value)} required />
                  <textarea
                    rows={5}
                    placeholder="Message body..."
                    value={emailBody}
                    onChange={(e) => setEmailBody(e.target.value)}
                    required
                    className="w-full rounded-lg border border-input bg-background p-2.5 text-xs focus:border-primary/50 focus:outline-none"
                  />
                  <div className="flex justify-end gap-2">
                    <Button type="button" variant="ghost" size="sm" onClick={() => setComposingEmail(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" size="sm" disabled={sendingEmail}>
                      <Send className="h-3.5 w-3.5" />
                      {sendingEmail ? "Sending..." : "Send"}
                    </Button>
                  </div>
                </form>
              ) : selectedEmail ? (
                <div className="space-y-3 rounded-xl border border-border p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold">{selectedEmail.subject || "(no subject)"}</h3>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        From: {selectedEmail.fromAddress} → {selectedEmail.toAddress}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => void handleDeleteEmail(selectedEmail.id)}
                        title="Delete email"
                      >
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setSelectedEmailId(null)}>
                        Back
                      </Button>
                    </div>
                  </div>
                  <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted/40 p-3 font-sans text-xs">
                    {selectedEmail.plainBody || selectedEmail.htmlBody || "(Empty body)"}
                  </pre>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      AI can receive on any <code className="font-mono">*@marspanel.app</code> address
                    </span>
                    <div className="flex items-center gap-1.5">
                      {emails.length > 0 && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void handleClearAllEmails()}
                        >
                          <Trash2 className="h-3.5 w-3.5 text-destructive" />
                          Clear all
                        </Button>
                      )}
                      <Button size="sm" onClick={() => setComposingEmail(true)} disabled={!postalConfigured}>
                        <Send className="h-3.5 w-3.5" />
                        Send Email
                      </Button>
                    </div>
                  </div>
                  {emails.length === 0 ? (
                    <p className="py-8 text-center text-xs text-muted-foreground">No emails received or sent yet.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {emails.map((em) => (
                        <div key={em.id} className="flex items-center justify-between gap-2 rounded-xl border border-border px-3 py-2 hover:bg-muted/30">
                          <button type="button" onClick={() => setSelectedEmailId(em.id)} className="flex min-w-0 flex-1 items-start gap-2 text-left">
                            {em.direction === "inbound" ? (
                              <ArrowDownLeft className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                            ) : (
                              <ArrowUpRight className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-xs font-semibold">{em.subject || "(no subject)"}</span>
                                <span className="shrink-0 text-[10px] text-muted-foreground">
                                  {new Date(em.createdAt).toLocaleTimeString()}
                                </span>
                              </div>
                              <p className="truncate text-[11px] text-muted-foreground">
                                {em.direction === "inbound" ? `${em.fromAddress} → ${em.toAddress}` : `To ${em.toAddress}`}
                              </p>
                            </div>
                          </button>
                          <Button variant="ghost" size="icon" onClick={() => void handleDeleteEmail(em.id)}>
                            <Trash2 className="h-3.5 w-3.5 text-destructive" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* REFS (.md) TAB */}
          {tab === "refs" && (
            <div className="space-y-4">
              {isMdEditorOpen ? (
                <form onSubmit={handleSaveMd} className="space-y-3">
                  <Input placeholder="workflow.md" value={mdName} onChange={(e) => setMdName(e.target.value)} autoFocus />
                  <textarea
                    rows={9}
                    placeholder="# Instructions&#10;&#10;- Step 1: ..."
                    value={mdContent}
                    onChange={(e) => setMdContent(e.target.value)}
                    className="w-full rounded-lg border border-input bg-background p-3 font-mono text-xs focus:border-primary/50 focus:outline-none"
                  />
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setCreatingMd(false);
                        setEditingMdId(null);
                      }}
                    >
                      Cancel
                    </Button>
                    <Button type="submit" size="sm" disabled={savingMd}>
                      {savingMd ? "Saving..." : "Save Reference"}
                    </Button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={mdInputRef}
                      type="file"
                      accept=".md,.markdown,.txt,text/markdown,text/plain"
                      multiple
                      className="hidden"
                      onChange={handleUploadMdFiles}
                    />
                    <Button size="sm" onClick={() => mdInputRef.current?.click()} disabled={savingMd}>
                      <Upload className="h-3.5 w-3.5" />
                      Upload .md
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setEditingMdId(null);
                        setMdName("");
                        setMdContent("");
                        setCreatingMd(true);
                      }}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Write .md note
                    </Button>
                  </div>
                  {refFiles.length === 0 ? (
                    <p className="py-8 text-center text-xs text-muted-foreground">
                      No reference docs yet. Active .md files guide what the AI should do.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {refFiles.map((f) => (
                        <div key={f.id} className="flex items-start justify-between gap-3 rounded-xl border border-border px-3.5 py-2.5">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate font-mono text-xs font-semibold">{f.name}</span>
                              <button
                                type="button"
                                onClick={() => void handleToggleMd(f)}
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold cursor-pointer ${
                                  f.inLibrary ? "bg-emerald-500/15 text-emerald-600" : "bg-muted text-muted-foreground"
                                }`}
                              >
                                {f.inLibrary ? "Active" : "Paused"}
                              </button>
                            </div>
                            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{f.content.trim() || "(Empty)"}</p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              onClick={() => {
                                setCreatingMd(false);
                                setEditingMdId(f.id);
                                setMdName(f.name);
                                setMdContent(f.content);
                              }}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button variant="ghost" size="icon" onClick={() => void handleDeleteMd(f.id)}>
                              <Trash2 className="h-3.5 w-3.5 text-destructive" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* MEMORIES TAB */}
          {tab === "memories" && (
            <div className="space-y-4">
              <form onSubmit={handleAddMemory} className="flex gap-2">
                <Input
                  placeholder="e.g. Always use my work email when filling forms..."
                  value={memoryDraft}
                  onChange={(e) => setMemoryDraft(e.target.value)}
                />
                <Button type="submit" size="sm" disabled={savingMemory || !memoryDraft.trim()}>
                  <Plus className="h-3.5 w-3.5" />
                  Save
                </Button>
              </form>
              {memories.length === 0 ? (
                <p className="py-8 text-center text-xs text-muted-foreground">No saved memories yet.</p>
              ) : (
                <div className="space-y-2">
                  {memories.map((m) => (
                    <div key={m.id} className="flex items-start justify-between gap-2 rounded-xl border border-border px-3.5 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="text-xs leading-relaxed">{m.content}</p>
                        <span className="mt-1 inline-block rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase text-muted-foreground">
                          {m.source}
                        </span>
                      </div>
                      <Button variant="ghost" size="icon" onClick={() => void handleDeleteMemory(m.id)}>
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* SCHEDULES TAB */}
          {tab === "schedules" && (
            <div className="space-y-4">
              {creatingSchedule ? (
                <form onSubmit={handleCreateSchedule} className="space-y-3 rounded-xl border border-border p-4">
                  <Input placeholder="Task name" value={schedName} onChange={(e) => setSchedName(e.target.value)} required />
                  <div className="grid grid-cols-2 gap-2">
                    <Input
                      type="number"
                      min={1}
                      max={10080}
                      value={schedInterval}
                      onChange={(e) => setSchedInterval(Math.max(1, Number(e.target.value) || 60))}
                      placeholder="Minutes"
                    />
                    <select
                      value={schedBrowserId}
                      onChange={(e) => setSchedBrowserId(e.target.value)}
                      className="h-9 rounded-lg border border-input bg-background px-2.5 text-xs"
                    >
                      <option value="__all__">All online browsers</option>
                      {activeBrowsers.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <textarea
                    rows={4}
                    placeholder="Prompt to run automatically..."
                    value={schedPrompt}
                    onChange={(e) => setSchedPrompt(e.target.value)}
                    required
                    className="w-full rounded-lg border border-input bg-background p-2.5 text-xs focus:border-primary/50 focus:outline-none"
                  />
                  <div className="flex justify-end gap-2">
                    <Button type="button" variant="ghost" size="sm" onClick={() => setCreatingSchedule(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" size="sm" disabled={savingSched}>
                      {savingSched ? "Saving..." : "Create"}
                    </Button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="flex justify-end">
                    <Button size="sm" onClick={() => setCreatingSchedule(true)}>
                      <Plus className="h-3.5 w-3.5" />
                      New Schedule
                    </Button>
                  </div>
                  {schedules.length === 0 ? (
                    <p className="py-8 text-center text-xs text-muted-foreground">No scheduled automations yet.</p>
                  ) : (
                    <div className="space-y-2">
                      {schedules.map((t) => (
                        <div key={t.id} className="space-y-1.5 rounded-xl border border-border px-3.5 py-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="truncate text-xs font-semibold">{t.name}</span>
                              <button
                                type="button"
                                onClick={() => void handleToggleSchedule(t)}
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold cursor-pointer ${
                                  t.enabled ? "bg-emerald-500/15 text-emerald-600" : "bg-muted text-muted-foreground"
                                }`}
                              >
                                {t.enabled ? `Every ${t.intervalMinutes}m` : "Paused"}
                              </button>
                              {t.lastStatus && (
                                <Badge variant={t.lastStatus === "failed" ? "destructive" : "secondary"}>
                                  {t.lastStatus}
                                </Badge>
                              )}
                            </div>
                            <div className="flex items-center gap-1">
                              <Button variant="ghost" size="icon" onClick={() => void handleRunScheduleNow(t)} title="Run now">
                                <Play className="h-3.5 w-3.5" />
                              </Button>
                              <Button variant="ghost" size="icon" onClick={() => void handleDeleteSchedule(t.id)} title="Delete">
                                <Trash2 className="h-3.5 w-3.5 text-destructive" />
                              </Button>
                            </div>
                          </div>
                          <p className="line-clamp-2 text-xs text-muted-foreground">{t.prompt}</p>
                          {t.lastChatId && (
                            <button
                              type="button"
                              className="text-[11px] underline text-muted-foreground hover:text-foreground"
                              onClick={() => {
                                onOpenChat(t.lastChatId!);
                                onClose();
                              }}
                            >
                              View last run chat
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
