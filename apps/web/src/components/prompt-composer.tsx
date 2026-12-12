"use client";

import { memo, useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Check,
  ChevronDown,
  FileText,
  FolderOpen,
  Globe,
  ImagePlus,
  Layers,
  Loader2,
  Mail,
  MonitorSmartphone,
  Paperclip,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Upload,
  X,
} from "lucide-react";
import type { BrowserDto, LibraryFileDto } from "@agent/shared";
import { apiFetch } from "@/lib/api";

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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const STARTER_PROMPTS = [
  { label: "Create & email a PDF", icon: FileText, prompt: "Create a clean PDF summary of our project milestones and email it to " },
  { label: "Check my inbox", icon: Mail, prompt: "Check my latest emails and summarize anything urgent." },
  { label: "Edit a saved PDF", icon: FolderOpen, prompt: "List my saved PDFs so we can review or edit one." },
  { label: "Browse & summarize", icon: Sparkles, prompt: "Open Wikipedia, search for Lagos, and summarize the first section." },
];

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
  libraryFiles: LibraryFileDto[];
  onLibraryFileAdded: (file: LibraryFileDto) => void;
  onOpenRefs: () => void;
  onSend: (
    content: string,
    images: Array<{ fileName: string; mimeType: string; dataBase64: string }>,
    libraryFileIds: string[],
  ) => Promise<boolean>;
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
  libraryFiles,
  onLibraryFileAdded,
  onOpenRefs,
  onSend,
  onStop,
}: PromptComposerProps) {
  const [draft, setDraft] = useState("");
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [pickingLibrary, setPickingLibrary] = useState(false);
  const [attachedImages, setAttachedImages] = useState<AttachedImage[]>([]);
  const [attachedFiles, setAttachedFiles] = useState<LibraryFileDto[]>([]);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const attachImgInputRef = useRef<HTMLInputElement | null>(null);
  const attachFileInputRef = useRef<HTMLInputElement | null>(null);

  // Auto-resize textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const maxH = centered ? 220 : 180;
    el.style.height = `${Math.min(el.scrollHeight, maxH)}px`;
  }, [draft, centered]);

  // Close attach menu on outside click
  useEffect(() => {
    if (!attachMenuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setAttachMenuOpen(false);
        setPickingLibrary(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [attachMenuOpen]);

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
  const attachBadgeCount = activeRefCount + attachedImages.length + attachedFiles.length;

  async function ingestFiles(files: File[]) {
    if (files.length === 0) return;
    setUploadError(null);
    const images: File[] = [];
    const docs: File[] = [];
    for (const f of files) {
      if (f.type.startsWith("image/")) images.push(f);
      else docs.push(f);
    }

    if (images.length > 0) {
      const added: AttachedImage[] = [];
      for (const file of images.slice(0, 5)) {
        const { dataBase64, previewUrl } = await fileToBase64(file);
        added.push({
          fileName: file.name,
          mimeType: file.type || "image/png",
          dataBase64,
          previewUrl,
        });
      }
      setAttachedImages((prev) => [...prev, ...added].slice(0, 5));
    }

    if (docs.length > 0) {
      setUploadingFile(true);
      try {
        for (const file of docs.slice(0, 5)) {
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
            setUploadError(res.error ?? `Failed to upload ${file.name}`);
            break;
          }
          onLibraryFileAdded(res.data.file);
          setAttachedFiles((prev) =>
            prev.some((x) => x.id === res.data!.file.id) ? prev : [...prev, res.data!.file].slice(0, 8),
          );
        }
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : "Failed to upload file.");
      } finally {
        setUploadingFile(false);
      }
    }
    setAttachMenuOpen(false);
    setPickingLibrary(false);
  }

  async function handleAttachPromptImages(e: React.ChangeEvent<HTMLInputElement>) {
    const selected = e.target.files;
    if (!selected || selected.length === 0) return;
    try {
      await ingestFiles(Array.from(selected));
    } finally {
      if (attachImgInputRef.current) attachImgInputRef.current.value = "";
    }
  }

  async function handleAttachLibraryDocs(e: React.ChangeEvent<HTMLInputElement>) {
    const selected = e.target.files;
    if (!selected || selected.length === 0) return;
    try {
      await ingestFiles(Array.from(selected));
    } finally {
      if (attachFileInputRef.current) attachFileInputRef.current.value = "";
    }
  }

  function handlePaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const items = e.clipboardData?.files;
    if (items && items.length > 0) {
      e.preventDefault();
      void ingestFiles(Array.from(items));
    }
  }

  function handleDrop(e: React.DragEvent<HTMLFormElement>) {
    e.preventDefault();
    setDragging(false);
    const dropped = Array.from(e.dataTransfer.files ?? []);
    if (dropped.length > 0) {
      void ingestFiles(dropped);
    }
  }

  async function submitCurrent(e?: React.FormEvent) {
    e?.preventDefault();
    const content = draft.trim();
    if ((!content && attachedFiles.length === 0 && attachedImages.length === 0) || sending || uploadingFile) return;

    const finalPrompt =
      content ||
      (attachedFiles.length > 0
        ? `Please review the attached file${attachedFiles.length > 1 ? "s" : ""}: ${attachedFiles.map((f) => f.name).join(", ")}`
        : "Please review the attached image.");

    const imagesToSend = attachedImages.map(({ fileName, mimeType, dataBase64 }) => ({
      fileName,
      mimeType,
      dataBase64,
    }));
    const fileIdsToSend = attachedFiles.map((f) => f.id);
    const prevDraft = draft;
    const prevImages = attachedImages;
    const prevFiles = attachedFiles;

    setDraft("");
    setAttachedImages([]);
    setAttachedFiles([]);
    setAttachMenuOpen(false);
    setPickingLibrary(false);
    setUploadError(null);

    const started = await onSend(finalPrompt, imagesToSend, fileIdsToSend);
    if (!started) {
      setDraft(prevDraft);
      setAttachedImages(prevImages);
      setAttachedFiles(prevFiles);
    }
  }

  const canSubmit =
    !sending &&
    !uploadingFile &&
    (draft.trim().length > 0 || attachedFiles.length > 0 || attachedImages.length > 0);

  return (
    <div className={`w-full ${centered ? "max-w-2xl" : "max-w-3xl"}`}>
      <form
        onSubmit={submitCurrent}
        onDragOver={(e) => {
          e.preventDefault();
          if (!dragging) setDragging(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node)) return;
          setDragging(false);
        }}
        onDrop={handleDrop}
        className={`group relative w-full rounded-[24px] border bg-card/95 backdrop-blur-md transition-all duration-200 ${
          dragging
            ? "border-primary ring-4 ring-primary/15 shadow-xl"
            : "border-border/90 shadow-[0_6px_30px_-10px_rgba(0,0,0,0.12)] focus-within:border-primary/45 focus-within:ring-4 focus-within:ring-primary/10 focus-within:shadow-[0_10px_36px_-10px_rgba(0,0,0,0.18)]"
        }`}
      >
        {dragging && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-[24px] bg-primary/5 backdrop-blur-[1px]">
            <div className="flex items-center gap-2 rounded-full border border-primary/30 bg-card px-4 py-2 text-xs font-medium text-primary shadow-md">
              <Upload className="h-4 w-4" />
              <span>Drop PDF, document, or image to attach</span>
            </div>
          </div>
        )}

        {/* Attached chips strip */}
        {(attachedImages.length > 0 || attachedFiles.length > 0 || uploadingFile || uploadError) && (
          <div className="flex flex-wrap items-center gap-2 px-4 pt-3.5 pb-1">
            {attachedFiles.map((file) => (
              <div
                key={file.id}
                className="inline-flex items-center gap-2 rounded-xl border border-primary/25 bg-primary/8 py-1.5 pr-2 pl-2.5 text-xs text-foreground"
              >
                <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-primary/15 text-primary">
                  <FileText className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0 leading-tight">
                  <p className="max-w-36 truncate font-medium">{file.name}</p>
                  <p className="text-[10px] text-muted-foreground">{formatBytes(file.sizeBytes)} · Saved</p>
                </div>
                <button
                  type="button"
                  onClick={() => setAttachedFiles((prev) => prev.filter((x) => x.id !== file.id))}
                  className="ml-0.5 rounded-md p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                  aria-label={`Remove ${file.name}`}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}

            {attachedImages.map((img, i) => (
              <div
                key={`${img.fileName}-${i}`}
                className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-muted/50 py-1 pr-2 pl-1.5 text-xs"
              >
                <img src={img.previewUrl} alt={img.fileName} className="h-7 w-7 rounded-lg object-cover" />
                <span className="max-w-28 truncate font-medium">{img.fileName}</span>
                <button
                  type="button"
                  onClick={() => setAttachedImages((prev) => prev.filter((_, idx) => idx !== i))}
                  className="rounded-md p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                  aria-label={`Remove ${img.fileName}`}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}

            {uploadingFile && (
              <div className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                <span>Saving file to library…</span>
              </div>
            )}

            {uploadError && (
              <div className="inline-flex items-center gap-1.5 rounded-xl border border-destructive/30 bg-destructive/10 px-2.5 py-1 text-xs text-destructive">
                <span>{uploadError}</span>
                <button type="button" onClick={() => setUploadError(null)}>
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>
        )}

        {/* Textarea */}
        <textarea
          ref={textareaRef}
          rows={centered ? 2 : 1}
          placeholder={
            browserTarget === ALL_BROWSERS_VALUE
              ? onlineBrowsers.length > 0
                ? `Ask anything, attach a PDF, or control ${onlineBrowsers.length} online ${onlineBrowsers.length === 1 ? "browser" : "browsers"}...`
                : "Ask anything, create/edit a PDF, or send an email..."
              : browserTarget === NO_BROWSER_VALUE
                ? "Message assistant, work with PDFs, or send an email..."
                : isSelectedOffline
                  ? `${formatBrowserName(selectedBrowser!)} is offline — reconnect extension or switch browser...`
                  : `Instruct ${selectedBrowser ? formatBrowserName(selectedBrowser) : "browser"} or attach a file...`
          }
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onPaste={handlePaste}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void submitCurrent();
            }
          }}
          disabled={sending}
          className="min-h-[48px] w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-[15px] leading-relaxed text-foreground placeholder:text-muted-foreground/80 focus:outline-none disabled:opacity-60"
        />

        {/* Bottom action toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Attach menu */}
            <div ref={menuRef} className="relative">
              <input
                ref={attachImgInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={handleAttachPromptImages}
              />
              <input
                ref={attachFileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={handleAttachLibraryDocs}
              />
              <button
                type="button"
                onClick={() => {
                  setAttachMenuOpen((v) => !v);
                  setPickingLibrary(false);
                }}
                disabled={sending}
                title="Attach PDF, file, image, or .md docs"
                className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                  attachBadgeCount > 0
                    ? "border-primary/35 bg-primary/10 text-primary hover:bg-primary/15"
                    : "border-border/80 bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground"
                }`}
              >
                <Paperclip className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Attach</span>
                {attachBadgeCount > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
                    {attachBadgeCount}
                  </span>
                )}
              </button>

              {attachMenuOpen && (
                <div className="absolute bottom-10 left-0 z-30 w-64 rounded-2xl border border-border bg-card p-1.5 shadow-2xl">
                  {pickingLibrary ? (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between px-2 py-1">
                        <span className="text-[11px] font-semibold text-muted-foreground">Saved Files & PDFs</span>
                        <button
                          type="button"
                          onClick={() => setPickingLibrary(false)}
                          className="text-[11px] text-primary hover:underline cursor-pointer"
                        >
                          Back
                        </button>
                      </div>
                      {libraryFiles.length === 0 ? (
                        <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                          No saved files yet. Upload a PDF first.
                        </p>
                      ) : (
                        <div className="max-h-52 space-y-0.5 overflow-y-auto">
                          {libraryFiles.map((file) => {
                            const selected = attachedFiles.some((x) => x.id === file.id);
                            return (
                              <button
                                key={file.id}
                                type="button"
                                onClick={() => {
                                  setAttachedFiles((prev) =>
                                    selected ? prev.filter((x) => x.id !== file.id) : [...prev, file].slice(0, 8),
                                  );
                                }}
                                className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors cursor-pointer ${
                                  selected ? "bg-primary/10 text-primary font-medium" : "hover:bg-muted"
                                }`}
                              >
                                <FileText className="h-3.5 w-3.5 shrink-0" />
                                <span className="min-w-0 flex-1 truncate">{file.name}</span>
                                {selected && <Check className="h-3.5 w-3.5 shrink-0" />}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      <button
                        type="button"
                        onClick={() => attachFileInputRef.current?.click()}
                        className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-medium hover:bg-muted cursor-pointer"
                      >
                        <Upload className="h-3.5 w-3.5 text-primary" />
                        <div className="min-w-0 flex-1">
                          <p>Upload PDF / File</p>
                          <p className="text-[10px] font-normal text-muted-foreground">Saves to library for reuse</p>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setPickingLibrary(true)}
                        className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-medium hover:bg-muted cursor-pointer"
                      >
                        <FolderOpen className="h-3.5 w-3.5 text-primary" />
                        <span className="flex-1">From saved library</span>
                        {libraryFiles.length > 0 && (
                          <span className="text-[10px] text-muted-foreground">{libraryFiles.length}</span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => attachImgInputRef.current?.click()}
                        className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-medium hover:bg-muted cursor-pointer"
                      >
                        <ImagePlus className="h-3.5 w-3.5 text-primary" />
                        <span className="flex-1">Attach image</span>
                        {attachedImages.length > 0 && (
                          <span className="text-[10px] text-muted-foreground">{attachedImages.length}</span>
                        )}
                      </button>
                      <div className="my-1 border-t border-border/60" />
                      <button
                        type="button"
                        onClick={() => {
                          setAttachMenuOpen(false);
                          onOpenRefs();
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-medium hover:bg-muted cursor-pointer"
                      >
                        <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                        <span className="flex-1">Reference .md docs</span>
                        {activeRefCount > 0 && (
                          <span className="text-[10px] text-emerald-600">{activeRefCount} active</span>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Browser target selector */}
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
                className={`h-8 appearance-none rounded-full border py-1 pr-7 pl-8 text-xs font-medium text-foreground transition-colors focus:border-primary/40 focus:outline-none cursor-pointer ${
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

            {/* Approval mode toggle */}
            <button
              type="button"
              onClick={onToggleApprovalMode}
              disabled={sending}
              title={
                approvalMode === "ask_first"
                  ? "Ask First: pauses for approval before clicking, typing, or sending emails"
                  : "Auto: runs without pausing for approval"
              }
              className={`inline-flex h-8 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 ${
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

          <div className="flex items-center gap-2">
            {!sending && (
              <span className="hidden text-[11px] text-muted-foreground/70 md:inline">
                Enter to send
              </span>
            )}
            {sending ? (
              <button
                type="button"
                onClick={onStop}
                disabled={stopping}
                title="Stop agent"
                aria-label="Stop agent"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-destructive text-destructive-foreground shadow-sm transition-transform hover:scale-105 active:scale-95 cursor-pointer disabled:opacity-50"
              >
                {stopping ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Square className="h-3.5 w-3.5 fill-current" />
                )}
              </button>
            ) : (
              <button
                type="submit"
                disabled={!canSubmit}
                aria-label="Send prompt"
                className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm transition-all hover:scale-105 hover:opacity-95 active:scale-95 cursor-pointer disabled:scale-100 disabled:opacity-30"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </form>

      {/* Starter prompt chips on centered landing state */}
      {centered && !sending && (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {STARTER_PROMPTS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.label}
                type="button"
                onClick={() => {
                  setDraft(item.prompt);
                  textareaRef.current?.focus();
                }}
                className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-card/80 px-3 py-1.5 text-xs text-muted-foreground transition-all hover:border-primary/35 hover:bg-card hover:text-foreground hover:shadow-xs cursor-pointer"
              >
                <Icon className="h-3.5 w-3.5 text-primary/80" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
});
