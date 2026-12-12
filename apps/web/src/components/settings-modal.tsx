"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  Brain,
  CalendarClock,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileText,
  FolderOpen,
  KeyRound,
  LogOut,
  Mail,
  MonitorSmartphone,
  Paperclip,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Send,
  Server,
  Settings,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
} from "lucide-react";
import type {
  BrowserDto,
  CreatePairingCodeResponse,
  EmailDto,
  LibraryFileDto,
  MailSettingsDto,
  MdFileDto,
  MemoryDto,
  ScheduledTaskDto,
} from "@agent/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fileToBase64 } from "@/components/prompt-composer";
import { apiFetch, getApiUrl } from "@/lib/api";

export type SettingsTab = "browsers" | "mail" | "email" | "files" | "refs" | "memories" | "schedules";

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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SettingsView({
  tab,
  onTabChange,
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
  libraryFiles,
  onLibraryFilesChange,
  mailSettings,
  onMailSettingsChange,
}: {
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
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
  libraryFiles: LibraryFileDto[];
  onLibraryFilesChange: (next: LibraryFileDto[]) => void;
  mailSettings: MailSettingsDto | null;
  onMailSettingsChange: (next: MailSettingsDto) => void;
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
  const [emailAttachmentIds, setEmailAttachmentIds] = useState<string[]>([]);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  // Mail server (SMTP/IMAP) local state
  const [savingMail, setSavingMail] = useState(false);
  const [testingSmtp, setTestingSmtp] = useState(false);
  const [testingImap, setTestingImap] = useState(false);
  const [syncingImap, setSyncingImap] = useState(false);
  const [showSmtpPass, setShowSmtpPass] = useState(false);
  const [showImapPass, setShowImapPass] = useState(false);
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState(587);
  const [smtpSecure, setSmtpSecure] = useState(false);
  const [smtpUser, setSmtpUser] = useState("");
  const [smtpPassword, setSmtpPassword] = useState("");
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState(993);
  const [imapSecure, setImapSecure] = useState(true);
  const [imapUser, setImapUser] = useState("");
  const [imapPassword, setImapPassword] = useState("");
  const [fromName, setFromName] = useState("");
  const [fromEmailForm, setFromEmailForm] = useState("");

  // Library files local state
  const libraryInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadingLibrary, setUploadingLibrary] = useState(false);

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
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!mailSettings) return;
    setSmtpHost(mailSettings.smtpHost);
    setSmtpPort(mailSettings.smtpPort);
    setSmtpSecure(mailSettings.smtpSecure);
    setSmtpUser(mailSettings.smtpUser);
    setImapHost(mailSettings.imapHost);
    setImapPort(mailSettings.imapPort);
    setImapSecure(mailSettings.imapSecure);
    setImapUser(mailSettings.imapUser);
    setFromName(mailSettings.fromName);
    setFromEmailForm(mailSettings.fromEmail);
  }, [mailSettings]);

  const activeBrowsers = browsers.filter((b) => !b.revokedAt);
  const revokedBrowsers = browsers.filter((b) => Boolean(b.revokedAt));
  const webhookUrl = `${getApiUrl().replace(/\/$/, "")}/api/webhooks/postal`;
  const selectedEmail = emails.find((e) => e.id === selectedEmailId) ?? null;
  const isMdEditorOpen = creatingMd || editingMdId !== null;
  const canSend = Boolean(mailSettings?.canSend || postalConfigured);

  const tabs: Array<{ id: SettingsTab; label: string; icon: typeof MonitorSmartphone; count?: number }> = [
    { id: "mail", label: "Mail & SMTP", icon: Server },
    { id: "files", label: "Files & PDFs", icon: FolderOpen, count: libraryFiles.length },
    { id: "browsers", label: "Browsers", icon: MonitorSmartphone, count: activeBrowsers.filter((b) => b.online).length },
    { id: "email", label: "Inbox", icon: Mail, count: emails.length },
    { id: "refs", label: ".md Docs", icon: FileText, count: refFiles.filter((f) => f.inLibrary).length },
    { id: "memories", label: "Memory", icon: Brain, count: memories.length },
    { id: "schedules", label: "Schedules", icon: CalendarClock, count: schedules.filter((s) => s.enabled).length },
  ];

  // --- Mail server actions ---
  async function handleSaveMailSettings(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSavingMail(true);
    try {
      const payload: Record<string, unknown> = {
        smtpHost: smtpHost.trim(),
        smtpPort: Number(smtpPort) || 587,
        smtpSecure,
        smtpUser: smtpUser.trim(),
        imapHost: imapHost.trim(),
        imapPort: Number(imapPort) || 993,
        imapSecure,
        imapUser: imapUser.trim(),
        fromName: fromName.trim(),
        fromEmail: fromEmailForm.trim(),
      };
      if (smtpPassword.trim()) payload.smtpPassword = smtpPassword.trim();
      if (imapPassword.trim()) payload.imapPassword = imapPassword.trim();

      const res = await apiFetch<{ settings: MailSettingsDto }>("/api/mail/settings", {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      if (!res.ok || !res.data) {
        setError(res.error ?? "Failed to save mail settings.");
        return;
      }
      onMailSettingsChange(res.data.settings);
      setSmtpPassword("");
      setImapPassword("");
      setNotice("Mail server settings saved securely.");
    } finally {
      setSavingMail(false);
    }
  }

  async function handleTestSmtp() {
    setError(null);
    setNotice(null);
    setTestingSmtp(true);
    try {
      const res = await apiFetch<{ ok: boolean }>("/api/mail/test-smtp", { method: "POST" });
      if (!res.ok) {
        setError(res.error ?? "SMTP test failed.");
        return;
      }
      setNotice("SMTP connection verified! Ready to send emails and PDF attachments.");
    } finally {
      setTestingSmtp(false);
    }
  }

  async function handleTestImap() {
    setError(null);
    setNotice(null);
    setTestingImap(true);
    try {
      const res = await apiFetch<{ ok: boolean }>("/api/mail/test-imap", { method: "POST" });
      if (!res.ok) {
        setError(res.error ?? "IMAP test failed.");
        return;
      }
      setNotice("IMAP connection verified!");
    } finally {
      setTestingImap(false);
    }
  }

  async function handleSyncImap() {
    setError(null);
    setNotice(null);
    setSyncingImap(true);
    try {
      const res = await apiFetch<{ ok: boolean; imported: number }>("/api/mail/sync", { method: "POST" });
      if (!res.ok) {
        setError(res.error ?? "IMAP sync failed.");
        return;
      }
      setNotice(`Inbox synced (${res.data?.imported ?? 0} new message${res.data?.imported === 1 ? "" : "s"}).`);
      await onRefreshEmails();
    } finally {
      setSyncingImap(false);
    }
  }

  // --- Library files actions ---
  async function handleUploadLibraryFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const selected = e.target.files;
    if (!selected || selected.length === 0) return;
    setError(null);
    setNotice(null);
    setUploadingLibrary(true);
    try {
      let next = [...libraryFiles];
      let uploadedCount = 0;
      for (const file of Array.from(selected)) {
        const { dataBase64 } = await fileToBase64(file);
        const res = await apiFetch<{ file: LibraryFileDto }>("/api/library", {
          method: "POST",
          body: JSON.stringify({
            name: file.name,
            mimeType: file.type || "application/octet-stream",
            dataBase64,
          }),
        });
        if (!res.ok || !res.data) {
          setError(res.error ?? `Failed to upload ${file.name}`);
          break;
        }
        next = [res.data.file, ...next];
        uploadedCount += 1;
      }
      onLibraryFilesChange(next);
      if (uploadedCount > 0) {
        setNotice(`Saved ${uploadedCount} file${uploadedCount === 1 ? "" : "s"} to your File Library for future use.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to upload file.");
    } finally {
      setUploadingLibrary(false);
      if (libraryInputRef.current) libraryInputRef.current.value = "";
    }
  }

  async function handleDeleteLibraryFile(id: string) {
    setError(null);
    const res = await apiFetch(`/api/library/${id}`, { method: "DELETE" });
    if (!res.ok) {
      setError(res.error ?? "Failed to delete file.");
      return;
    }
    onLibraryFilesChange(libraryFiles.filter((f) => f.id !== id));
    setEmailAttachmentIds((prev) => prev.filter((x) => x !== id));
  }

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
    setNotice(null);
    setSendingEmail(true);
    try {
      const res = await apiFetch<{ email: EmailDto }>("/api/emails/send", {
        method: "POST",
        body: JSON.stringify({
          to: emailTo,
          subject: emailSubject,
          body: emailBody,
          ...(emailAttachmentIds.length > 0 ? { attachmentIds: emailAttachmentIds } : {}),
        }),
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
      setEmailAttachmentIds([]);
      setNotice("Email sent successfully.");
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
    <div className="min-h-screen bg-background">
      {/* Sticky top header */}
      <header className="sticky top-0 z-20 border-b border-border/80 bg-background/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Dashboard</span>
            </Link>
            <div className="flex items-center gap-2">
              <Settings className="h-4 w-4 text-primary" />
              <h1 className="text-sm font-semibold tracking-tight sm:text-base">Settings</h1>
            </div>
          </div>

          <Button variant="ghost" size="sm" onClick={() => void onLogout()} className="text-muted-foreground">
            <LogOut className="h-3.5 w-3.5" />
            <span>Sign out</span>
          </Button>
        </div>
      </header>

      <div className="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-6 sm:px-6 md:flex-row">
        {/* Sidebar / Mobile horizontal tabs */}
        <nav className="flex gap-1 overflow-x-auto pb-1 md:w-52 md:shrink-0 md:flex-col md:overflow-visible md:pb-0">
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setError(null);
                  setNotice(null);
                  onTabChange(t.id);
                }}
                className={`inline-flex shrink-0 items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-medium transition-colors cursor-pointer md:w-full ${
                  active
                    ? "bg-primary/10 text-primary border border-primary/25 shadow-xs"
                    : "text-muted-foreground hover:bg-muted/70 hover:text-foreground border border-transparent"
                }`}
              >
                <span className="flex items-center gap-2">
                  <Icon className="h-4 w-4" />
                  <span>{t.label}</span>
                </span>
                {t.count !== undefined && t.count > 0 && (
                  <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-foreground">
                    {t.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Main Content Area */}
        <main className="min-w-0 flex-1 space-y-4">
          {error && (
            <div className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs text-destructive">
              {error}
            </div>
          )}
          {notice && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-700 dark:text-emerald-400">
              {notice}
            </div>
          )}

          {/* MAIL & SMTP TAB */}
          {tab === "mail" && (
            <form onSubmit={handleSaveMailSettings} className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-card p-4">
                <div>
                  <h2 className="text-sm font-semibold">Email & SMTP Configuration</h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Configure SMTP so the agent can send emails and PDF attachments directly from your own mailbox.
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <Badge variant={mailSettings?.smtpConfigured ? "success" : "secondary"}>
                    {mailSettings?.smtpConfigured ? "SMTP Ready" : "SMTP Not Set"}
                  </Badge>
                  <Badge variant={mailSettings?.imapConfigured ? "success" : "secondary"}>
                    {mailSettings?.imapConfigured ? "IMAP Ready" : "IMAP Optional"}
                  </Badge>
                </div>
              </div>

              {/* Sender Identity */}
              <div className="space-y-3 rounded-2xl border border-border bg-card p-5">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Sender Identity
                </h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className="text-xs font-medium">From Name</label>
                    <Input
                      placeholder="e.g. Alex Rivera"
                      value={fromName}
                      onChange={(e) => setFromName(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium">From Email</label>
                    <Input
                      type="email"
                      placeholder="e.g. alex@yourdomain.com"
                      value={fromEmailForm}
                      onChange={(e) => setFromEmailForm(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              {/* Outbound SMTP */}
              <div className="space-y-3 rounded-2xl border border-border bg-card p-5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Outbound SMTP
                  </h3>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void handleTestSmtp()}
                    disabled={testingSmtp || !mailSettings?.smtpConfigured}
                  >
                    <Send className="h-3.5 w-3.5" />
                    {testingSmtp ? "Testing..." : "Test SMTP"}
                  </Button>
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1 sm:col-span-2">
                    <label className="text-xs font-medium">SMTP Host</label>
                    <Input
                      placeholder="smtp.gmail.com / smtp.resend.com / mail.yourdomain.com"
                      value={smtpHost}
                      onChange={(e) => setSmtpHost(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium">Port</label>
                    <Input
                      type="number"
                      min={1}
                      max={65535}
                      value={smtpPort}
                      onChange={(e) => setSmtpPort(Number(e.target.value) || 587)}
                    />
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className="text-xs font-medium">SMTP Username</label>
                    <Input
                      placeholder="you@yourdomain.com"
                      value={smtpUser}
                      onChange={(e) => setSmtpUser(e.target.value)}
                      autoComplete="off"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="flex items-center justify-between text-xs font-medium">
                      <span>SMTP Password / App Password</span>
                      {mailSettings?.smtpPasswordSet && (
                        <span className="text-[10px] text-emerald-600">Saved (leave blank to keep)</span>
                      )}
                    </label>
                    <div className="relative">
                      <Input
                        type={showSmtpPass ? "text" : "password"}
                        placeholder={mailSettings?.smtpPasswordSet ? "••••••••••••" : "Enter SMTP password"}
                        value={smtpPassword}
                        onChange={(e) => setSmtpPassword(e.target.value)}
                        autoComplete="new-password"
                        className="pr-9"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSmtpPass((v) => !v)}
                        className="absolute top-1/2 right-2.5 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                      >
                        {showSmtpPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={smtpSecure}
                    onChange={(e) => setSmtpSecure(e.target.checked)}
                    className="h-4 w-4 rounded border-border"
                  />
                  <span>Use implicit TLS/SSL (usually checked for port 465, unchecked for STARTTLS on port 587)</span>
                </label>
              </div>

              {/* Inbound IMAP */}
              <div className="space-y-3 rounded-2xl border border-border bg-card p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Inbound IMAP (Optional)
                  </h3>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void handleTestImap()}
                      disabled={testingImap || !mailSettings?.imapConfigured}
                    >
                      {testingImap ? "Testing..." : "Test IMAP"}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void handleSyncImap()}
                      disabled={syncingImap || !mailSettings?.imapConfigured}
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${syncingImap ? "animate-spin" : ""}`} />
                      Sync Now
                    </Button>
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1 sm:col-span-2">
                    <label className="text-xs font-medium">IMAP Host</label>
                    <Input
                      placeholder="imap.gmail.com / mail.yourdomain.com"
                      value={imapHost}
                      onChange={(e) => setImapHost(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium">Port</label>
                    <Input
                      type="number"
                      min={1}
                      max={65535}
                      value={imapPort}
                      onChange={(e) => setImapPort(Number(e.target.value) || 993)}
                    />
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className="text-xs font-medium">IMAP Username</label>
                    <Input
                      placeholder="you@yourdomain.com"
                      value={imapUser}
                      onChange={(e) => setImapUser(e.target.value)}
                      autoComplete="off"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="flex items-center justify-between text-xs font-medium">
                      <span>IMAP Password</span>
                      {mailSettings?.imapPasswordSet && (
                        <span className="text-[10px] text-emerald-600">Saved</span>
                      )}
                    </label>
                    <div className="relative">
                      <Input
                        type={showImapPass ? "text" : "password"}
                        placeholder={mailSettings?.imapPasswordSet ? "••••••••••••" : "Enter IMAP password"}
                        value={imapPassword}
                        onChange={(e) => setImapPassword(e.target.value)}
                        autoComplete="new-password"
                        className="pr-9"
                      />
                      <button
                        type="button"
                        onClick={() => setShowImapPass((v) => !v)}
                        className="absolute top-1/2 right-2.5 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                      >
                        {showImapPass ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                  <input
                    type="checkbox"
                    checked={imapSecure}
                    onChange={(e) => setImapSecure(e.target.checked)}
                    className="h-4 w-4 rounded border-border"
                  />
                  <span>Use TLS/SSL (recommended for port 993)</span>
                </label>
              </div>

              <div className="flex justify-end">
                <Button type="submit" disabled={savingMail}>
                  <Save className="h-4 w-4" />
                  {savingMail ? "Saving..." : "Save Mail Settings"}
                </Button>
              </div>
            </form>
          )}

          {/* FILES & PDFS TAB */}
          {tab === "files" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-5">
                <div>
                  <h2 className="text-sm font-semibold">Saved Files & PDFs</h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Upload PDFs, documents, or files once. The AI can read, edit, email, or upload them to websites whenever needed.
                  </p>
                </div>
                <div>
                  <input
                    ref={libraryInputRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={handleUploadLibraryFiles}
                  />
                  <Button size="sm" onClick={() => libraryInputRef.current?.click()} disabled={uploadingLibrary}>
                    <Upload className="h-3.5 w-3.5" />
                    {uploadingLibrary ? "Uploading..." : "Upload File / PDF"}
                  </Button>
                </div>
              </div>

              {libraryFiles.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-border bg-card/50 py-12 text-center">
                  <FolderOpen className="mx-auto mb-2 h-7 w-7 text-muted-foreground/60" />
                  <p className="text-xs font-medium text-foreground">No saved files yet</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Upload a PDF here or attach one in chat — files created or requested by the agent also appear here.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {libraryFiles.map((file) => (
                    <div
                      key={file.id}
                      className="flex items-start justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <FileText className="h-4 w-4 shrink-0 text-primary" />
                          <span className="truncate text-sm font-medium">{file.name}</span>
                          <Badge variant={file.source === "agent" ? "default" : "secondary"}>
                            {file.source === "agent" ? "AI Created" : "Uploaded"}
                          </Badge>
                          <span className="text-[11px] text-muted-foreground">{formatBytes(file.sizeBytes)}</span>
                        </div>
                        {file.extractedText && (
                          <p className="mt-1.5 line-clamp-2 text-xs text-muted-foreground">
                            {file.extractedText}
                          </p>
                        )}
                        <p className="mt-1 text-[10px] text-muted-foreground">
                          {file.mimeType} · Saved {formatRelativeTime(file.createdAt)}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <a
                          href={`${getApiUrl()}/api/library/${file.id}/download`}
                          target="_blank"
                          rel="noreferrer"
                          title="Download file"
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                          <Download className="h-4 w-4" />
                        </a>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => void handleDeleteLibraryFile(file.id)}
                          title="Delete file"
                        >
                          <Trash2 className="h-4 w-4 text-destructive" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* BROWSERS TAB */}
          {tab === "browsers" && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-border bg-card p-5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold">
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
                  <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-border bg-muted/40 px-4 py-3">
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
                  <p className="rounded-2xl border border-border bg-card py-10 text-center text-xs text-muted-foreground">
                    No paired browsers yet. Generate a code above and paste it into the Chrome extension.
                  </p>
                ) : (
                  activeBrowsers.map((b) => (
                    <div
                      key={b.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-card px-4 py-3"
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
                                className="h-8 w-44 text-xs"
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
                      <div key={b.id} className="flex items-center justify-between rounded-xl bg-muted/40 px-3.5 py-2 text-xs text-muted-foreground">
                        <span>{b.name}</span>
                        <span>Revoked</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* INBOX TAB */}
          {tab === "email" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-card px-4 py-3 text-xs">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">Mailbox</span>
                    <Badge variant={canSend ? "success" : "secondary"}>
                      {mailSettings?.smtpConfigured
                        ? `SMTP · ${mailSettings.fromEmail || mailSettings.smtpUser}`
                        : postalConfigured
                          ? fromEmail ?? "Postal Connected"
                          : "Configure SMTP in Mail tab"}
                    </Badge>
                  </div>
                  <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                    Webhook: {webhookUrl}
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  {mailSettings?.imapConfigured && (
                    <Button variant="outline" size="sm" onClick={() => void handleSyncImap()} disabled={syncingImap}>
                      <RefreshCw className={`h-3.5 w-3.5 ${syncingImap ? "animate-spin" : ""}`} />
                      Sync
                    </Button>
                  )}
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
                    {copiedWebhook ? "Copied" : "Copy URL"}
                  </Button>
                </div>
              </div>

              {composingEmail ? (
                <form onSubmit={handleSendEmail} className="space-y-3 rounded-2xl border border-border bg-card p-5">
                  <Input placeholder="To (e.g. user@example.com)" value={emailTo} onChange={(e) => setEmailTo(e.target.value)} required />
                  <Input placeholder="Subject" value={emailSubject} onChange={(e) => setEmailSubject(e.target.value)} required />
                  <textarea
                    rows={6}
                    placeholder="Message body..."
                    value={emailBody}
                    onChange={(e) => setEmailBody(e.target.value)}
                    required
                    className="w-full rounded-xl border border-input bg-background p-3 text-xs focus:border-primary/50 focus:outline-none"
                  />
                  {libraryFiles.length > 0 && (
                    <div className="space-y-1.5 rounded-xl border border-border bg-muted/30 p-3">
                      <p className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                        <Paperclip className="h-3.5 w-3.5" />
                        Attach files from your Library (requires SMTP)
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {libraryFiles.map((f) => {
                          const selected = emailAttachmentIds.includes(f.id);
                          return (
                            <button
                              key={f.id}
                              type="button"
                              onClick={() =>
                                setEmailAttachmentIds((prev) =>
                                  selected ? prev.filter((id) => id !== f.id) : [...prev, f.id],
                                )
                              }
                              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors cursor-pointer ${
                                selected
                                  ? "border-primary bg-primary/10 text-primary font-medium"
                                  : "border-border bg-background text-muted-foreground hover:text-foreground"
                              }`}
                            >
                              <FileText className="h-3 w-3" />
                              <span className="max-w-40 truncate">{f.name}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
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
                <div className="space-y-3 rounded-2xl border border-border bg-card p-5">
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
                  <pre className="max-h-80 overflow-y-auto whitespace-pre-wrap rounded-xl bg-muted/40 p-3.5 font-sans text-xs">
                    {selectedEmail.plainBody || selectedEmail.htmlBody || "(Empty body)"}
                  </pre>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      {canSend ? "Ready to send emails and PDF attachments." : "Configure SMTP in Mail & SMTP to send emails."}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {emails.length > 0 && (
                        <Button variant="outline" size="sm" onClick={() => void handleClearAllEmails()}>
                          <Trash2 className="h-3.5 w-3.5 text-destructive" />
                          Clear all
                        </Button>
                      )}
                      <Button size="sm" onClick={() => setComposingEmail(true)} disabled={!canSend}>
                        <Send className="h-3.5 w-3.5" />
                        Compose Email
                      </Button>
                    </div>
                  </div>
                  {emails.length === 0 ? (
                    <p className="rounded-2xl border border-border bg-card py-10 text-center text-xs text-muted-foreground">
                      No emails received or sent yet.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      {emails.map((em) => (
                        <div key={em.id} className="flex items-center justify-between gap-2 rounded-2xl border border-border bg-card px-4 py-2.5 hover:bg-muted/30">
                          <button type="button" onClick={() => setSelectedEmailId(em.id)} className="flex min-w-0 flex-1 items-start gap-2.5 text-left cursor-pointer">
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
                <form onSubmit={handleSaveMd} className="space-y-3 rounded-2xl border border-border bg-card p-5">
                  <Input placeholder="workflow.md" value={mdName} onChange={(e) => setMdName(e.target.value)} autoFocus />
                  <textarea
                    rows={10}
                    placeholder="# Instructions&#10;&#10;- Step 1: ..."
                    value={mdContent}
                    onChange={(e) => setMdContent(e.target.value)}
                    className="w-full rounded-xl border border-input bg-background p-3 font-mono text-xs focus:border-primary/50 focus:outline-none"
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
                    <p className="rounded-2xl border border-border bg-card py-10 text-center text-xs text-muted-foreground">
                      No reference docs yet. Active .md files guide what the AI should do.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {refFiles.map((f) => (
                        <div key={f.id} className="flex items-start justify-between gap-3 rounded-2xl border border-border bg-card px-4 py-3">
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
                <p className="rounded-2xl border border-border bg-card py-10 text-center text-xs text-muted-foreground">
                  No saved memories yet.
                </p>
              ) : (
                <div className="space-y-2">
                  {memories.map((m) => (
                    <div key={m.id} className="flex items-start justify-between gap-2 rounded-2xl border border-border bg-card px-4 py-3">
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
                <form onSubmit={handleCreateSchedule} className="space-y-3 rounded-2xl border border-border bg-card p-5">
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
                      className="h-10 rounded-lg border border-input bg-background px-2.5 text-xs"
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
                    className="w-full rounded-xl border border-input bg-background p-3 text-xs focus:border-primary/50 focus:outline-none"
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
                    <p className="rounded-2xl border border-border bg-card py-10 text-center text-xs text-muted-foreground">
                      No scheduled automations yet.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {schedules.map((t) => (
                        <div key={t.id} className="space-y-1.5 rounded-2xl border border-border bg-card px-4 py-3">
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
                              className="text-[11px] underline text-muted-foreground hover:text-foreground cursor-pointer"
                              onClick={() => onOpenChat(t.lastChatId!)}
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
        </main>
      </div>
    </div>
  );
}
