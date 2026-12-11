"use client";

import { useState } from "react";
import {
  ArrowUpDown,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Eye,
  Globe,
  ImagePlus,
  Keyboard,
  Layers,
  ListChecks,
  Loader2,
  MousePointerClick,
  Upload,
  Wrench,
  X,
  XCircle,
} from "lucide-react";

export interface ToolStepItem {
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

function getToolIcon(toolName: string) {
  switch (toolName) {
    case "navigate":
      return Globe;
    case "read_page":
      return Eye;
    case "click":
      return MousePointerClick;
    case "type_text":
    case "press_key":
      return Keyboard;
    case "screenshot":
      return Camera;
    case "list_tabs":
    case "open_tab":
    case "switch_tab":
    case "close_tab":
      return Layers;
    case "select_option":
      return ListChecks;
    case "scroll":
      return ArrowUpDown;
    case "wait_for":
      return Clock;
    case "request_image":
      return ImagePlus;
    case "upload_file":
      return Upload;
    default:
      return Wrench;
  }
}

function formatHost(raw: unknown): string {
  if (typeof raw !== "string" || !raw) return "";
  try {
    const url = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
    return url.hostname + (url.pathname !== "/" ? url.pathname.slice(0, 28) : "");
  } catch {
    return raw.slice(0, 40);
  }
}

function describeTool(toolName: string, args: Record<string, unknown>): { title: string; detail?: string } {
  switch (toolName) {
    case "list_tabs":
      return { title: "Listed open tabs" };
    case "open_tab":
      return {
        title: args.url ? "Opened tab" : "Opened new tab",
        detail: args.url ? formatHost(args.url) : undefined,
      };
    case "switch_tab":
      return { title: "Switched tab", detail: args.tabId ? `#${args.tabId}` : undefined };
    case "close_tab":
      return { title: "Closed tab", detail: args.tabId ? `#${args.tabId}` : undefined };
    case "navigate":
      return { title: "Navigated", detail: formatHost(args.url) };
    case "read_page":
      return { title: "Read page content" };
    case "screenshot":
      return { title: "Captured screenshot" };
    case "click":
      return {
        title: args.doubleClick ? "Double-clicked element" : args.button === "right" ? "Right-clicked element" : "Clicked element",
        detail: typeof args.ref === "string" ? args.ref : undefined,
      };
    case "type_text": {
      const text = typeof args.text === "string" ? args.text : "";
      const preview = text.length > 32 ? `${text.slice(0, 32)}…` : text;
      return {
        title: "Typed text",
        detail: `"${preview}"${typeof args.ref === "string" ? ` → ${args.ref}` : ""}`,
      };
    }
    case "press_key":
      return {
        title: "Pressed key",
        detail: typeof args.key === "string" ? args.key : undefined,
      };
    case "select_option":
      return {
        title: "Selected option",
        detail: typeof args.value === "string" ? args.value : undefined,
      };
    case "scroll":
      return {
        title: `Scrolled ${String(args.direction ?? "down")}`,
        detail: args.amount ? `${args.amount}px` : undefined,
      };
    case "wait_for":
      return {
        title: args.text ? "Waited for text" : "Waited",
        detail: args.text ? `"${String(args.text)}"` : args.ms ? `${args.ms}ms` : undefined,
      };
    case "request_image":
      return {
        title: "Asked for image",
        detail: typeof args.prompt === "string" ? args.prompt.slice(0, 48) : undefined,
      };
    case "upload_file":
      return {
        title: "Uploaded file",
        detail: [
          typeof args.fileName === "string" ? args.fileName : undefined,
          typeof args.ref === "string" ? `→ ${args.ref}` : undefined,
        ]
          .filter(Boolean)
          .join(" "),
      };
    default:
      return { title: toolName };
  }
}

export function ToolCallGroup({
  steps,
  isRunning = false,
  defaultExpanded = false,
}: {
  steps: ToolStepItem[];
  isRunning?: boolean;
  defaultExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded || isRunning);
  const [openStepId, setOpenStepId] = useState<string | null>(null);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  if (steps.length === 0) return null;

  const activeStep = steps.find((s) => s.status === "started");
  const failedCount = steps.filter((s) => s.status === "failed" || Boolean(s.error)).length;
  const activeDesc = activeStep ? describeTool(activeStep.toolName, activeStep.args) : null;

  return (
    <div className="my-2">
      <div className="overflow-hidden rounded-xl border border-border/80 bg-muted/25 transition-colors">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-xs transition-colors hover:bg-muted/40"
        >
          <div className="flex min-w-0 items-center gap-2">
            {isRunning || activeStep ? (
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
            ) : failedCount > 0 ? (
              <XCircle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
            ) : (
              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600">
                <Check className="h-2.5 w-2.5" />
              </span>
            )}
            <span className="truncate font-medium text-foreground/90">
              {activeDesc
                ? `${activeDesc.title}${activeDesc.detail ? ` · ${activeDesc.detail}` : ""}…`
                : `Used ${steps.length} browser ${steps.length === 1 ? "action" : "actions"}`}
            </span>
          </div>
          <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
            {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </span>
        </button>

        {expanded && (
          <div className="border-t border-border/60 px-3 py-2">
            <div className="relative space-y-1.5 pl-4 before:absolute before:top-2 before:bottom-2 before:left-[7px] before:w-px before:bg-border/80">
              {steps.map((step) => {
                const Icon = getToolIcon(step.toolName);
                const desc = describeTool(step.toolName, step.args);
                const browserTag = typeof step.args._browser === "string" ? step.args._browser : null;
                const isStepRunning = step.status === "started";
                const isStepFailed = step.status === "failed" || Boolean(step.error);
                const isDetailOpen = openStepId === step.id;

                const cleanArgs = { ...step.args };
                delete cleanArgs._browser;

                return (
                  <div key={step.id} className="relative">
                    <span
                      className={`absolute top-2 -left-4 flex h-3.5 w-3.5 items-center justify-center rounded-full border bg-background ${
                        isStepRunning
                          ? "border-primary text-primary"
                          : isStepFailed
                            ? "border-destructive/60 text-destructive"
                            : "border-emerald-500/50 text-emerald-600"
                      }`}
                    >
                      {isStepRunning ? (
                        <Loader2 className="h-2 w-2 animate-spin" />
                      ) : isStepFailed ? (
                        <X className="h-2 w-2" />
                      ) : (
                        <Check className="h-2 w-2" />
                      )}
                    </span>

                    <div className="rounded-lg border border-transparent px-2 py-1 transition-colors hover:border-border/60 hover:bg-background/70">
                      <button
                        type="button"
                        onClick={() => setOpenStepId(isDetailOpen ? null : step.id)}
                        className="flex w-full items-center justify-between gap-2 text-left text-xs"
                      >
                        <div className="flex min-w-0 items-center gap-1.5">
                          <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                          <span className="font-medium text-foreground/90">{desc.title}</span>
                          {desc.detail && (
                            <span className="truncate font-mono text-[11px] text-muted-foreground">
                              {desc.detail}
                            </span>
                          )}
                          {browserTag && (
                            <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                              {browserTag}
                            </span>
                          )}
                        </div>
                        <span className="shrink-0 text-[10px] text-muted-foreground">
                          {isDetailOpen ? "Hide" : "Details"}
                        </span>
                      </button>

                      {step.error && (
                        <p className="mt-1 rounded bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
                          {step.error}
                        </p>
                      )}

                      {step.screenshotDataUrl && (
                        <button
                          type="button"
                          onClick={() => setLightboxSrc(step.screenshotDataUrl!)}
                          className="mt-2 block overflow-hidden rounded-lg border border-border/80 shadow-xs transition-opacity hover:opacity-90"
                        >
                          <img
                            src={step.screenshotDataUrl}
                            alt="Browser screenshot"
                            className="max-h-52 w-auto object-contain"
                          />
                        </button>
                      )}

                      {isDetailOpen && (
                        <div className="mt-1.5 space-y-1 rounded-md bg-muted/60 p-2 font-mono text-[11px] text-muted-foreground">
                          {Object.keys(cleanArgs).length > 0 && (
                            <div>
                              <span className="font-semibold text-foreground/80">args: </span>
                              <span className="break-all">{JSON.stringify(cleanArgs)}</span>
                            </div>
                          )}
                          {step.result !== undefined && step.result !== null && (
                            <div>
                              <span className="font-semibold text-foreground/80">result: </span>
                              <span className="break-all">
                                {JSON.stringify(step.result).slice(0, 600)}
                              </span>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {lightboxSrc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-6 backdrop-blur-xs"
          onClick={() => setLightboxSrc(null)}
        >
          <img
            src={lightboxSrc}
            alt="Full screenshot"
            className="max-h-[90vh] max-w-[90vw] rounded-xl border border-white/15 shadow-2xl"
          />
        </div>
      )}
    </div>
  );
}
