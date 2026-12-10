"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { LogOut, MonitorSmartphone, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { apiFetch } from "@/lib/api";

export default function HomePage() {
  const router = useRouter();
  const [status, setStatus] = useState<"loading" | "authenticated">("loading");
  const [serverHealthy, setServerHealthy] = useState<boolean | null>(null);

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
    })();
    return () => {
      active = false;
    };
  }, [router]);

  async function handleLogout() {
    await apiFetch("/api/auth/logout", { method: "POST" });
    router.replace("/login");
  }

  if (status === "loading") {
    return (
      <main className="flex min-h-screen items-center justify-center p-4">
        <p className="text-sm text-muted-foreground">Checking session...</p>
      </main>
    );
  }

  return (
    <div className="min-h-screen">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2.5">
            <MonitorSmartphone className="h-5 w-5 text-primary" />
            <span className="font-semibold tracking-tight">Personal Browser Agent</span>
          </div>
          <div className="flex items-center gap-3">
            <Badge variant={serverHealthy ? "success" : "destructive"}>
              {serverHealthy === null ? "Checking API..." : serverHealthy ? "API + DB Healthy" : "API Unreachable"}
            </Badge>
            <Button variant="outline" size="sm" onClick={handleLogout}>
              <LogOut className="h-4 w-4" />
              Sign out
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl p-4 md:p-6">
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-emerald-600" />
              <CardTitle>Phase 1 Ready</CardTitle>
            </div>
            <CardDescription>
              Authentication, shared Zod schemas, PostgreSQL migrations, and Next.js shell are running.
            </CardDescription>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            Next in Phase 2: Chrome extension pairing and live browser online/offline presence.
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
