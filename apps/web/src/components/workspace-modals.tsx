"use client";

import { useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Brain,
  CalendarClock,
  Check,
  Copy,
  Mail,
  Play,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  X,
} from "lucide-react";
import type { BrowserDto, EmailDto, MemoryDto, ScheduledTaskDto } from "@agent/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiFetch, getApiUrl } from "@/lib/api";

export function EmailsModal({
  open,
  emails,
  postalConfigured,
  fromEmail,
  loading,
  onClose,
  onRefresh,
  onChange,
}: {
  open: boolean;
  emails: EmailDto[];
  postalConfigured: boolean;
  fromEmail: string | null;
  loading: boolean;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onChange: (next: EmailDto[]) => void;
}) {
  const [composing, setComposing] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const webhookUrl = `${getApiUrl().replace(/\/$/, "")}/api/webhooks/postal`;
  const selectedEmail = emails.find((e) => e.id === selectedId) ?? null;

  async function handleCopyWebhook() {
    await navigator.clipboard.writeText(webhookUrl);
    setCopiedWebhook(true);
    setTimeout(() => setCopiedWebhook(false), 2000);
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSending(true);
    try {
      const res = await apiFetch<{ email: EmailDto }>("/api/emails/send", {
        method: "POST",
        body: JSON.stringify({ to, subject, body }),
      });
      if (!res.ok || !res.data) {
        setError(res.error ?? "Failed to send email.");
        return;
      }
      onChange([res.data.email, ...emails]);
      setComposing(false);
      setTo("");
      setSubject("");
      setBody("");
    } finally {
      setSending(false);
    }
  }

  async function handleDelete(id: string) {
    const res = await apiFetch(`/api/emails/${id}`, { method: "DELETE" });
    if (res.ok) {
      onChange(emails.filter((e) => e.id !== id));
      if (selectedId === id) setSelectedId(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="flex items-center gap-2">
            <Mail className="h-4 w-4 text-primary" />
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold">Postal Email Inbox</h2>
                <Badge variant={postalConfigured ? "success" : "secondary"}>
                  {postalConfigured ? "Postal Connected" : "Webhook Only"}
                </Badge>
              </div>
              {fromEmail && (
                <p className="text-[11px] text-muted-foreground">Sending as {fromEmail}</p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" onClick={() => void onRefresh()} disabled={loading}>
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </Button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 text-muted-foreground hover:bg-muted"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3.5 py-2.5 text-xs">
            <div className="min-w-0 flex-1">
              <p className="font-medium text-foreground">Postal Incoming Webhook URL</p>
              <p className="truncate font-mono text-[11px] text-muted-foreground">{webhookUrl}</p>
            </div>
            <Button variant="outline" size="sm" onClick={() => void handleCopyWebhook()}>
              {copiedWebhook ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedWebhook ? "Copied" : "Copy"}
            </Button>
          </div>

          {error && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}

          {composing ? (
            <form onSubmit={handleSend} className="space-y-3 rounded-xl border border-border p-4">
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">To</label>
                <Input
                  placeholder="user@example.com"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Subject</label>
                <Input
                  placeholder="Subject"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Message</label>
                <textarea
                  rows={6}
                  placeholder="Write your message..."
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  required
                  className="w-full rounded-lg border border-input bg-background p-2.5 text-xs focus:border-primary/50 focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setComposing(false)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={sending}>
                  <Send className="h-3.5 w-3.5" />
                  {sending ? "Sending..." : "Send Email"}
                </Button>
              </div>
            </form>
          ) : selectedEmail ? (
            <div className="space-y-3 rounded-xl border border-border p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold">{selectedEmail.subject || "(no subject)"}</h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    From: {selectedEmail.fromAddress} · To: {selectedEmail.toAddress}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {new Date(selectedEmail.createdAt).toLocaleString()}
                  </p>
                </div>
                <Button variant="ghost" size="sm" onClick={() => setSelectedId(null)}>
                  Back
                </Button>
              </div>
              <pre className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-lg bg-muted/40 p-3 font-sans text-xs leading-relaxed">
                {selectedEmail.plainBody || selectedEmail.htmlBody || "(Empty body)"}
              </pre>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">
                  {emails.length} {emails.length === 1 ? "message" : "messages"}
                </span>
                <Button
                  size="sm"
                  onClick={() => {
                    setError(null);
                    setComposing(true);
                  }}
                  disabled={!postalConfigured}
                  title={postalConfigured ? "Compose email" : "Set POSTAL_BASE_URL & POSTAL_API_KEY on server"}
                >
                  <Send className="h-3.5 w-3.5" />
                  Send Email
                </Button>
              </div>

              {emails.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border py-10 text-center">
                  <Mail className="mx-auto mb-2 h-7 w-7 text-muted-foreground/60" />
                  <p className="text-sm font-medium">No emails yet</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Point a Postal HTTP webhook at the URL above to receive emails, or set{" "}
                    <code>POSTAL_BASE_URL</code> + <code>POSTAL_API_KEY</code> to send.
                  </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {emails.map((email) => (
                    <div
                      key={email.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-border px-3.5 py-2.5 transition-colors hover:bg-muted/30"
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedId(email.id)}
                        className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
                      >
                        {email.direction === "inbound" ? (
                          <ArrowDownLeft className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                        ) : (
                          <ArrowUpRight className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-xs font-semibold">
                              {email.subject || "(no subject)"}
                            </span>
                            <span className="shrink-0 text-[10px] text-muted-foreground">
                              {new Date(email.createdAt).toLocaleTimeString()}
                            </span>
                          </div>
                          <p className="truncate text-[11px] text-muted-foreground">
                            {email.direction === "inbound" ? `From ${email.fromAddress}` : `To ${email.toAddress}`}
                            {email.plainBody ? ` — ${email.plainBody.slice(0, 80)}` : ""}
                          </p>
                        </div>
                      </button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void handleDelete(email.id)}
                        title="Delete"
                      >
                        <Trash2 className="h-3.5 w-3.5 text-destructive" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function MemoriesModal({
  open,
  memories,
  onClose,
  onChange,
}: {
  open: boolean;
  memories: MemoryDto[];
  onClose: () => void;
  onChange: (next: MemoryDto[]) => void;
}) {
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = content.trim();
    if (!trimmed) return;
    setError(null);
    setSaving(true);
    try {
      const res = await apiFetch<{ memory: MemoryDto }>("/api/memories", {
        method: "POST",
        body: JSON.stringify({ content: trimmed }),
      });
      if (!res.ok || !res.data) {
        setError(res.error ?? "Failed to save memory.");
        return;
      }
      onChange([res.data.memory, ...memories]);
      setContent("");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    const res = await apiFetch(`/api/memories/${id}`, { method: "DELETE" });
    if (res.ok) {
      onChange(memories.filter((m) => m.id !== id));
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="flex items-center gap-2">
            <Brain className="h-4 w-4 text-primary" />
            <div>
              <h2 className="text-sm font-semibold">Long-Term Memory</h2>
              <p className="text-[11px] text-muted-foreground">
                Facts & preferences remembered across every chat (editable anytime).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-muted-foreground hover:bg-muted"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {error && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}

          <form onSubmit={handleAdd} className="flex gap-2">
            <Input
              placeholder="e.g. Always use my work email when filling forms..."
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
            <Button type="submit" size="sm" disabled={saving || !content.trim()}>
              <Plus className="h-3.5 w-3.5" />
              Save
            </Button>
          </form>

          {memories.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border py-10 text-center">
              <Brain className="mx-auto mb-2 h-7 w-7 text-muted-foreground/60" />
              <p className="text-sm font-medium">No memories saved yet</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Add facts above or tell the AI &ldquo;remember that...&rdquo; in chat.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {memories.map((m) => (
                <div
                  key={m.id}
                  className="flex items-start justify-between gap-3 rounded-xl border border-border px-3.5 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-xs leading-relaxed text-foreground">{m.content}</p>
                    <div className="mt-1 flex items-center gap-2 text-[10px] text-muted-foreground">
                      <span className="rounded bg-muted px-1.5 py-0.5 uppercase">{m.source}</span>
                      <span>{new Date(m.createdAt).toLocaleDateString()}</span>
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void handleDelete(m.id)}
                    title="Delete memory"
                  >
                    <Trash2 className="h-3.5 w-3.5 text-destructive" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function SchedulesModal({
  open,
  schedules,
  browsers,
  onClose,
  onChange,
  onOpenChat,
}: {
  open: boolean;
  schedules: ScheduledTaskDto[];
  browsers: BrowserDto[];
  onClose: () => void;
  onChange: (next: ScheduledTaskDto[]) => void;
  onOpenChat: (chatId: string) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [intervalMinutes, setIntervalMinutes] = useState(60);
  const [browserId, setBrowserId] = useState<string>("__all__");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const res = await apiFetch<{ schedule: ScheduledTaskDto }>("/api/schedules", {
        method: "POST",
        body: JSON.stringify({
          name,
          prompt,
          intervalMinutes,
          browserMode: browserId === "__all__" ? "all" : "single",
          browserId: browserId === "__all__" ? null : browserId,
          enabled: true,
        }),
      });
      if (!res.ok || !res.data) {
        setError(res.error ?? "Failed to create schedule.");
        return;
      }
      onChange([res.data.schedule, ...schedules]);
      setCreating(false);
      setName("");
      setPrompt("");
      setIntervalMinutes(60);
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(task: ScheduledTaskDto) {
    const res = await apiFetch<{ schedule: ScheduledTaskDto }>(`/api/schedules/${task.id}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled: !task.enabled }),
    });
    if (res.ok && res.data) {
      onChange(schedules.map((s) => (s.id === task.id ? res.data!.schedule : s)));
    }
  }

  async function handleRunNow(task: ScheduledTaskDto) {
    await apiFetch(`/api/schedules/${task.id}/run`, { method: "POST" });
    onChange(
      schedules.map((s) => (s.id === task.id ? { ...s, lastStatus: "running" } : s)),
    );
  }

  async function handleDelete(id: string) {
    const res = await apiFetch(`/api/schedules/${id}`, { method: "DELETE" });
    if (res.ok) {
      onChange(schedules.filter((s) => s.id !== id));
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-primary" />
            <div>
              <h2 className="text-sm font-semibold">Scheduled Automations</h2>
              <p className="text-[11px] text-muted-foreground">
                Run browser tasks automatically on a recurring interval.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-muted-foreground hover:bg-muted"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {error && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}

          {creating ? (
            <form onSubmit={handleCreate} className="space-y-3 rounded-xl border border-border p-4">
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Task Name</label>
                <Input
                  placeholder="Check inbox & summarize"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">Every (minutes)</label>
                  <Input
                    type="number"
                    min={1}
                    max={10080}
                    value={intervalMinutes}
                    onChange={(e) => setIntervalMinutes(Math.max(1, Number(e.target.value) || 60))}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">Target Browser</label>
                  <select
                    value={browserId}
                    onChange={(e) => setBrowserId(e.target.value)}
                    className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                  >
                    <option value="__all__">All online browsers</option>
                    {browsers
                      .filter((b) => !b.revokedAt)
                      .map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                  </select>
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Prompt</label>
                <textarea
                  rows={4}
                  placeholder="Open my dashboard and check for new alerts..."
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  required
                  className="w-full rounded-lg border border-input bg-background p-2.5 text-xs focus:border-primary/50 focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setCreating(false)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={saving}>
                  {saving ? "Saving..." : "Create Schedule"}
                </Button>
              </div>
            </form>
          ) : (
            <>
              <div className="flex justify-end">
                <Button size="sm" onClick={() => setCreating(true)}>
                  <Plus className="h-3.5 w-3.5" />
                  New Schedule
                </Button>
              </div>

              {schedules.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border py-10 text-center">
                  <CalendarClock className="mx-auto mb-2 h-7 w-7 text-muted-foreground/60" />
                  <p className="text-sm font-medium">No scheduled tasks yet</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Create a recurring prompt to run automatically in the background.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {schedules.map((task) => (
                    <div
                      key={task.id}
                      className="rounded-xl border border-border px-3.5 py-3 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="truncate text-xs font-semibold">{task.name}</span>
                          <button
                            type="button"
                            onClick={() => void handleToggle(task)}
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              task.enabled
                                ? "bg-emerald-500/15 text-emerald-600"
                                : "bg-muted text-muted-foreground"
                            }`}
                          >
                            {task.enabled ? `Every ${task.intervalMinutes}m` : "Paused"}
                          </button>
                          {task.lastStatus && (
                            <Badge variant={task.lastStatus === "failed" ? "destructive" : "secondary"}>
                              {task.lastStatus}
                            </Badge>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void handleRunNow(task)}
                            title="Run now"
                          >
                            <Play className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void handleDelete(task.id)}
                            title="Delete"
                          >
                            <Trash2 className="h-3.5 w-3.5 text-destructive" />
                          </Button>
                        </div>
                      </div>

                      <p className="line-clamp-2 text-xs text-muted-foreground">{task.prompt}</p>

                      <div className="flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
                        <span>Next: {new Date(task.nextRunAt).toLocaleTimeString()}</span>
                        {task.lastChatId && (
                          <button
                            type="button"
                            className="underline hover:text-foreground"
                            onClick={() => {
                              onOpenChat(task.lastChatId!);
                              onClose();
                            }}
                          >
                            View last run chat
                          </button>
                        )}
                        {task.lastError && (
                          <span className="text-destructive">{task.lastError}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
