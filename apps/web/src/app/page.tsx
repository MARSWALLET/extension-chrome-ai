"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  Copy,
  KeyRound,
  LogOut,
  MonitorSmartphone,
  Pencil,
  RefreshCw,
  Trash2,
  Wifi,
  WifiOff,
} from "lucide-react";
import type { BrowserDto, CreatePairingCodeResponse, ServerToWebMessage } from "@agent/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { apiFetch } from "@/lib/api";
import { getWsUrl } from "@/lib/ws";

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
  const [serverHealthy, setServerHealthy] = useState<boolean | null>(null);
  const [wsConnected, setWsConnected] = useState(false);

  const [browsers, setBrowsers] = useState<BrowserDto[]>([]);
  const [loadingBrowsers, setLoadingBrowsers] = useState(false);

  const [pairCode, setPairCode] = useState<CreatePairingCodeResponse | null>(null);
  const [generatingCode, setGeneratingCode] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);

  const loadBrowsers = useCallback(async () => {
    setLoadingBrowsers(true);
    try {
      const res = await apiFetch<{ browsers: BrowserDto[] }>("/api/browsers");
      if (res.ok && res.data) {
        setBrowsers(res.data.browsers);
      }
    } finally {
      setLoadingBrowsers(false);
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

      const health = await apiFetch<{ status: string; db: string }>("/health");
      if (active) {
        setServerHealthy(health.ok && health.data?.status === "ok");
      }

      if (active) {
        await loadBrowsers();
      }
    })();
    return () => {
      active = false;
    };
  }, [router, loadBrowsers]);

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
  const revokedBrowsers = browsers.filter((b) => Boolean(b.revokedAt));

  return (
    <div className="min-h-screen">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2.5">
            <MonitorSmartphone className="h-5 w-5 text-primary" />
            <span className="font-semibold tracking-tight">Personal Browser Agent</span>
          </div>
          <div className="flex items-center gap-2.5">
            <Badge variant={serverHealthy ? "success" : "destructive"}>
              {serverHealthy === null ? "Checking API..." : serverHealthy ? "API + DB Healthy" : "API Unreachable"}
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

      <main className="mx-auto flex max-w-5xl flex-col gap-6 p-4 md:p-6">
        {error && (
          <div className="rounded-md bg-destructive/10 px-4 py-3 text-sm text-destructive" role="alert">
            {error}
          </div>
        )}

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
    </div>
  );
}
