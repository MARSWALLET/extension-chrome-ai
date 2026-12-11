"use client";

import { memo, useRef, useState } from "react";
import {
  ArrowUp,
  ChevronDown,
  FileText,
  Globe,
  ImagePlus,
  Layers,
  Loader2,
  MonitorSmartphone,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Square,
  X,
} from "lucide-react";
import type { BrowserDto } from "@agent/shared";

export const ALL_BROWSERS_VALUE = "__all__";
export const NO_BROWSER_VALUE = "__none__";

export interface AttachedImage {
  fileName: string;
  mimeType: string;
  dataBase64: string;
  previewUrl: string;
}

export function fileToBase64(file: File): Promise<{ dataBase64: string; previewUrl: string }> {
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

interface PromptComposerProps {
  centered: boolean;
  sending: boolean;
  stopping: boolean;
  browsers: BrowserDto[];
  browserTarget: string;
  onBrowserTargetChange: (value: string) => void;
  approvalMode: "auto" | "ask_first";
  onToggleApprovalMode: () => void;
  activeRefCount: number;
  onOpenRefs: () => void;
  onSend: (content: string, images: Array<{ fileName: string; mimeType: string; dataBase64: string }>) => Promise<boolean>;
  onStop: () => void;
}

export const PromptComposer = memo(function PromptComposer({
  centered,
  sending,
  stopping,
  browsers,
  browserTarget,
  onBrowserTargetChange,
  approvalMode,
  onToggleApprovalMode,
  activeRefCount,
  onOpenRefs,
  onSend,
  onStop,
}: PromptComposerProps) {
  const [draft, setDraft] = useState("");
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [attachedImages, setAttachedImages] = useState<AttachedImage[]>([]);
  const attachImgInputRef = useRef<HTMLInputElement | null>(null);

  const activeBrowsers = browsers.filter((b) => !b.revokedAt);
  const onlineBrowsers = activeBrowsers.filter((b) => b.online);
  const nameCounts = new Map<string, number>();
  for (const b of activeBrowsers) {
    const key = b.name.trim().toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  const formatBrowserName = (b: BrowserDto) =>
    (nameCounts.get(b.name.trim().toLowerCase()) ?? 0) > 1
      ? `${b.name} (${b.id.slice(0, 4)})`
      : b.name;
  const selectedBrowser =
    browserTarget !== ALL_BROWSERS_VALUE && browserTarget !== NO_BROWSER_VALUE
      ? activeBrowsers.find((b) => b.id === browserTarget) ?? null
      : null;
  const isSelectedOffline = Boolean(selectedBrowser && !selectedBrowser.online);
  const attachBadgeCount = activeRefCount + attachedImages.length;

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
      setAttachMenuOpen(false);
    } finally {
      if (attachImgInputRef.current) attachImgInputRef.current.value = "";
    }
  }

  async function submitCurrent(e?: React.FormEvent) {
    e?.preventDefault();
    const content = draft.trim();
    if (!content || sending) return;

    const imagesToSend = attachedImages.map(({ fileName, mimeType, dataBase64 }) => ({
      fileName,
      mimeType,
      dataBase64,
    }));
    const prevDraft = draft;
    const prevImages = attachedImages;
    setDraft("");
    setAttachedImages([]);
    setAttachMenuOpen(false);

    const started = await onSend(content, imagesToSend);
    if (!started) {
      setDraft(prevDraft);
      setAttachedImages(prevImages);
    }
  }

  return (
    <form
      onSubmit={submitCurrent}
      className={`relative w-full rounded-2xl border border-border bg-card shadow-sm transition-shadow focus-within:border-primary/40 focus-within:shadow-md ${
        centered ? "max-w-2xl" : "max-w-3xl"
      }`}
    >
      {attachedImages.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3.5 pt-3">
          {attachedImages.map((img, i) => (
            <div
              key={`${img.fileName}-${i}`}
              className="flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 py-1 pr-2 pl-1.5 text-xs"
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
        rows={centered ? 3 : 2}
        placeholder={
          browserTarget === ALL_BROWSERS_VALUE
            ? onlineBrowsers.length > 0
              ? `Prompt across ${onlineBrowsers.length} online ${onlineBrowsers.length === 1 ? "browser" : "browsers"}...`
              : "Pair a browser or ask anything..."
            : browserTarget === NO_BROWSER_VALUE
              ? "Ask anything (chat only)..."
              : isSelectedOffline
                ? `${formatBrowserName(selectedBrowser!)} is offline — reconnect extension or switch browser...`
                : `Prompt ${selectedBrowser ? formatBrowserName(selectedBrowser) : "browser"}...`
        }
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void submitCurrent();
          }
        }}
        disabled={sending}
        className="w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-60"
      />

      <div className="flex items-center justify-between gap-2 px-3 pb-2.5">
        <div className="flex items-center gap-1.5">
          <div className="relative">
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
              onClick={() => setAttachMenuOpen((v) => !v)}
              disabled={sending}
              title="Attach image or .md reference docs"
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                attachBadgeCount > 0
                  ? "border-primary/35 bg-primary/10 text-primary hover:bg-primary/15"
                  : "border-border/80 bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground"
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
              {attachBadgeCount > 0 && (
                <span className="text-[11px] font-semibold">{attachBadgeCount}</span>
              )}
            </button>

            {attachMenuOpen && (
              <div className="absolute bottom-10 left-0 z-30 w-52 rounded-xl border border-border bg-card p-1.5 shadow-xl">
                <button
                  type="button"
                  onClick={() => attachImgInputRef.current?.click()}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium hover:bg-muted cursor-pointer"
                >
                  <ImagePlus className="h-3.5 w-3.5 text-primary" />
                  <span>Attach image</span>
                  {attachedImages.length > 0 && (
                    <span className="ml-auto text-[10px] text-muted-foreground">{attachedImages.length}</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAttachMenuOpen(false);
                    onOpenRefs();
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium hover:bg-muted cursor-pointer"
                >
                  <FileText className="h-3.5 w-3.5 text-primary" />
                  <span>Reference .md docs</span>
                  {activeRefCount > 0 && (
                    <span className="ml-auto text-[10px] text-emerald-600">{activeRefCount} active</span>
                  )}
                </button>
              </div>
            )}
          </div>

          <div className="relative inline-flex items-center">
            <span className="pointer-events-none absolute left-2.5 text-muted-foreground">
              {browserTarget === ALL_BROWSERS_VALUE ? (
                <Layers className="h-3.5 w-3.5 text-primary" />
              ) : browserTarget === NO_BROWSER_VALUE ? (
                <Globe className="h-3.5 w-3.5" />
              ) : (
                <MonitorSmartphone
                  className={`h-3.5 w-3.5 ${isSelectedOffline ? "text-amber-500" : "text-emerald-600"}`}
                />
              )}
            </span>
            <select
              aria-label="Select target browser"
              value={browserTarget}
              onChange={(e) => onBrowserTargetChange(e.target.value)}
              disabled={sending}
              className={`h-8 appearance-none rounded-lg border py-1 pr-7 pl-8 text-xs font-medium text-foreground transition-colors focus:border-primary/40 focus:outline-none cursor-pointer ${
                isSelectedOffline
                  ? "border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/15"
                  : "border-border/80 bg-muted/40 hover:bg-muted"
              }`}
            >
              <option value={ALL_BROWSERS_VALUE}>
                All browsers ({onlineBrowsers.length} online)
              </option>
              {activeBrowsers.map((b) => (
                <option key={b.id} value={b.id}>
                  {formatBrowserName(b)} · {b.online ? "Online" : "Offline"}
                </option>
              ))}
              <option value={NO_BROWSER_VALUE}>Chat only</option>
            </select>
            <ChevronDown className="pointer-events-none absolute right-2 h-3.5 w-3.5 text-muted-foreground" />
          </div>

          <button
            type="button"
            onClick={onToggleApprovalMode}
            disabled={sending}
            title={
              approvalMode === "ask_first"
                ? "Ask First: asks approval before actions"
                : "Auto: runs without pausing"
            }
            className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 ${
              approvalMode === "ask_first"
                ? "border-amber-500/40 bg-amber-500/10 text-amber-600"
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
            onClick={onStop}
            disabled={stopping}
            title="Stop agent"
            aria-label="Stop agent"
            className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-destructive text-destructive-foreground transition-opacity hover:opacity-90 cursor-pointer disabled:opacity-50"
          >
            {stopping ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Square className="h-3.5 w-3.5 fill-current" />
            )}
          </button>
        ) : (
          <button
            type="submit"
            disabled={!draft.trim()}
            aria-label="Send prompt"
            className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-primary text-primary-foreground transition-opacity hover:opacity-90 cursor-pointer disabled:opacity-35"
          >
            <ArrowUp className="h-4 w-4" />
          </button>
        )}
      </div>
    </form>
  );
});
