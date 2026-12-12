"use client";

import { memo, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { getApiUrl } from "@/lib/api";
import {
  ArrowUpDown,
  Bookmark,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  Eye,
  FileText,
  FolderOpen,
  Globe,
  HelpCircle,
  ImagePlus,
  Keyboard,
  Layers,
  ListChecks,
  Loader2,
  Mail,
  Maximize2,
  MousePointerClick,
  Send,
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
  screenshotUrl?: string | null;
  error?: string | null;
  createdAt?: string;
}

function resolveScreenshotSrc(step: ToolStepItem): string | null {
  if (step.screenshotDataUrl) return step.screenshotDataUrl;
  if (step.screenshotUrl) return `${getApiUrl().replace(/\/$/, "")}${step.screenshotUrl}`;
  return null;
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
    case "request_file":
    case "read_file":
    case "create_pdf":
    case "edit_pdf":
      return FileText;
    case "list_files":
      return FolderOpen;
    case "upload_file":
      return Upload;
    case "list_emails":
    case "read_email":
    case "delete_email":
      return Mail;
    case "send_email":
      return Send;
    case "ask_user":
      return HelpCircle;
    case "save_memory":
      return Bookmark;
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
    case "request_file":
      return {
        title: "Requested file",
        detail: typeof args.prompt === "string" ? args.prompt.slice(0, 48) : undefined,
      };
    case "list_files":
      return { title: "Listed saved files" };
    case "read_file":
      return { title: "Read saved file" };
    case "create_pdf":
      return {
        title: "Created PDF",
        detail: typeof args.name === "string" ? args.name : undefined,
      };
    case "edit_pdf":
      return {
        title: "Edited PDF",
        detail: typeof args.action === "string" ? args.action.replace(/_/g, " ") : undefined,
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
    case "list_emails":
      return { title: "Checked email inbox" };
    case "read_email":
      return { title: "Read email" };
    case "delete_email":
      return {
        title: args.deleteAll ? "Cleared emails" : "Deleted email",
        detail: typeof args.id === "string" ? args.id.slice(0, 8) : undefined,
      };
    case "send_email":
      return {
        title: "Sent email",
        detail: typeof args.to === "string" ? args.to : undefined,
      };
    case "ask_user":
      return {
        title: "Asked user",
        detail: typeof args.question === "string" ? args.question.slice(0, 48) : undefined,
      };
    case "save_memory":
      return {
        title: "Saved memory",
        detail: typeof args.content === "string" ? args.content.slice(0, 48) : undefined,
      };
    default:
      return { title: toolName };
  }
}

export const ToolCallGroup = memo(function ToolCallGroup({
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

  useEffect(() => {
    if (!lightboxSrc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightboxSrc(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxSrc]);

  if (steps.length === 0) return null;

  const activeStep = steps.find((s) => s.status === "started");
  const failedCount = steps.filter((s) => s.status === "failed" || Boolean(s.error)).length;
  const activeDesc = activeStep ? describeTool(activeStep.toolName, activeStep.args) : null;
  const screenshotSteps = steps
    .map((s) => ({ step: s, src: resolveScreenshotSrc(s) }))
    .filter((item): item is { step: ToolStepItem; src: string } => Boolean(item.src));

  return (
    <div className="my-1.5">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border/80 bg-muted/35 px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
      >
        {expanded ? (
          <ChevronDown className="h-3 w-3 shrink-0" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0" />
        )}
        {isRunning || activeStep ? (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-primary" />
        ) : failedCount > 0 ? (
          <XCircle className="h-3 w-3 shrink-0 text-amber-500" />
        ) : (
          <Check className="h-3 w-3 shrink-0 text-emerald-600" />
        )}
        <span className="truncate">
          {activeDesc
            ? `${activeDesc.title}${activeDesc.detail ? ` · ${activeDesc.detail}` : ""}…`
            : `${steps.length} ${steps.length === 1 ? "action" : "actions"}`}
        </span>
      </button>

      {expanded && (
        <div className="mt-1.5 ml-2 border-l border-border/80 pl-3">
          <div className="space-y-1">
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
                <div key={step.id} className="rounded-lg">
                  <button
                    type="button"
                    onClick={() => setOpenStepId(isDetailOpen ? null : step.id)}
                    className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs transition-colors hover:bg-muted/50"
                  >
                    {isDetailOpen ? (
                      <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />
                    )}
                    {isStepRunning ? (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin text-primary" />
                    ) : isStepFailed ? (
                      <X className="h-3 w-3 shrink-0 text-destructive" />
                    ) : (
                      <Check className="h-3 w-3 shrink-0 text-emerald-600" />
                    )}
                    <Icon className="h-3 w-3 shrink-0 text-muted-foreground" />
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
                  </button>

                  {step.error && (
                    <p className="mt-0.5 ml-6 rounded bg-destructive/10 px-2 py-1 text-[11px] text-destructive">
                      {step.error}
                    </p>
                  )}

                  {isDetailOpen && (
                    <div className="mt-1 ml-5 space-y-1.5 border-l border-border/70 pl-3">
                      {Object.keys(cleanArgs).length > 0 && (
                        <div className="rounded-md bg-muted/50 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                          <span className="font-semibold text-foreground/80">input: </span>
                          <span className="break-all">{JSON.stringify(cleanArgs)}</span>
                        </div>
                      )}
                      {step.result !== undefined && step.result !== null && (
                        <div className="rounded-md bg-muted/50 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                          <span className="font-semibold text-foreground/80">output: </span>
                          <span className="break-all">
                            {JSON.stringify(step.result).slice(0, 600)}
                          </span>
                        </div>
                      )}
                      {resolveScreenshotSrc(step) && (
                        <button
                          type="button"
                          onClick={() => setLightboxSrc(resolveScreenshotSrc(step)!)}
                          className="block overflow-hidden rounded-lg border border-border/80 shadow-xs transition-opacity hover:opacity-90"
                        >
                          <img
                            src={resolveScreenshotSrc(step)!}
                            alt="Browser screenshot"
                            loading="lazy"
                            className="max-h-52 w-auto object-contain"
                          />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {(() => {
        const createdFiles = steps
          .filter((s) => (s.toolName === "create_pdf" || s.toolName === "edit_pdf") && !s.error && s.result && typeof s.result === "object")
          .map((s) => s.result as { id?: string; name?: string; sizeBytes?: number; pageCount?: number })
          .filter((r): r is { id: string; name: string; sizeBytes?: number; pageCount?: number } => Boolean(r.id && r.name));
        if (createdFiles.length === 0) return null;
        return (
          <div className="mt-2 flex flex-wrap gap-2">
            {createdFiles.map((file) => (
              <a
                key={file.id}
                href={`${getApiUrl().replace(/\/$/, "")}/api/library/${file.id}/download`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2.5 rounded-xl border border-border bg-card px-3 py-2 text-xs shadow-xs transition-colors hover:border-primary/40 hover:bg-muted/40"
              >
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <FileText className="h-4 w-4" />
                </span>
                <span className="min-w-0 leading-tight">
                  <span className="block max-w-48 truncate font-medium text-foreground">{file.name}</span>
                  <span className="block text-[10px] text-muted-foreground">
                    PDF{file.pageCount ? ` · ${file.pageCount} page${file.pageCount === 1 ? "" : "s"}` : ""} · Click to download
                  </span>
                </span>
                <Download className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              </a>
            ))}
          </div>
        );
      })()}

      {screenshotSteps.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2.5">
          {screenshotSteps.map(({ step: shot, src }) => {
            const browserTag = typeof shot.args._browser === "string" ? shot.args._browser : null;
            const shotMeta =
              shot.result && typeof shot.result === "object"
                ? (shot.result as { title?: string; url?: string })
                : null;
            const caption = shotMeta?.title || shotMeta?.url || browserTag || "Screenshot";
            return (
              <button
                key={`inline-${shot.id}`}
                type="button"
                onClick={() => setLightboxSrc(src)}
                className="group relative w-full max-w-sm select-none overflow-hidden rounded-xl border border-border bg-card text-left shadow-xs transition-all hover:border-primary/40 hover:shadow-sm cursor-pointer sm:w-auto sm:max-w-xs"
              >
                <div className="relative bg-muted/30">
                  <img
                    src={src}
                    alt={caption}
                    loading="lazy"
                    draggable={false}
                    className="max-h-56 w-full object-contain sm:max-h-48"
                  />
                  <span className="absolute top-2 right-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white opacity-90 transition-opacity group-hover:opacity-100">
                    <Maximize2 className="h-3.5 w-3.5" />
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-border/70 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                  <span className="truncate font-medium">{caption}</span>
                  {browserTag && (
                    <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                      {browserTag}
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {lightboxSrc &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-[100] flex flex-col bg-black/92"
            style={{ height: "100dvh", width: "100%" }}
            onClick={() => setLightboxSrc(null)}
          >
            <div
              className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 px-4 py-3 text-white"
              onClick={(e) => e.stopPropagation()}
            >
              <span className="text-xs font-medium text-white/80">Screenshot</span>
              <div className="flex items-center gap-2">
                <a
                  href={lightboxSrc}
                  download={`screenshot-${Date.now()}.png`}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/15 px-3.5 text-xs font-medium text-white hover:bg-white/25"
                >
                  <Download className="h-4 w-4" />
                  <span>Save</span>
                </a>
                <button
                  type="button"
                  aria-label="Close screenshot"
                  onClick={() => setLightboxSrc(null)}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25 cursor-pointer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div
              className="flex flex-1 overflow-auto p-3 sm:p-6"
              style={{ touchAction: "pinch-zoom pan-x pan-y" }}
            >
              <img
                src={lightboxSrc}
                alt="Full screenshot"
                onClick={(e) => e.stopPropagation()}
                className="m-auto max-h-[calc(100dvh-5.5rem)] max-w-full rounded-lg border border-white/15 object-contain shadow-2xl"
              />
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
});
