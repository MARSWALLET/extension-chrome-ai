"use client";

import { useRef, useState } from "react";
import { FileText, Pencil, Plus, Trash2, Upload, X } from "lucide-react";
import type { MdFileDto } from "@agent/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiFetch } from "@/lib/api";

interface ReferencesModalProps {
  open: boolean;
  files: MdFileDto[];
  onClose: () => void;
  onChange: (nextFiles: MdFileDto[]) => void;
}

export function ReferencesModal({ open, files, onClose, onChange }: ReferencesModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [draftContent, setDraftContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  function openNewEditor() {
    setEditingId(null);
    setDraftName("");
    setDraftContent("");
    setError(null);
    setCreating(true);
  }

  function openEditEditor(file: MdFileDto) {
    setCreating(false);
    setEditingId(file.id);
    setDraftName(file.name);
    setDraftContent(file.content);
    setError(null);
  }

  function closeEditor() {
    setCreating(false);
    setEditingId(null);
    setDraftName("");
    setDraftContent("");
    setError(null);
  }

  async function handleUploadFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const selected = e.target.files;
    if (!selected || selected.length === 0) return;
    setError(null);
    setSaving(true);
    try {
      let updated = [...files];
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
        updated = [res.data.file, ...updated];
      }
      onChange(updated);
    } finally {
      setSaving(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function handleSaveEditor(e: React.FormEvent) {
    e.preventDefault();
    const name = draftName.trim();
    if (!name) {
      setError("Please enter a filename (e.g. instructions.md).");
      return;
    }
    setError(null);
    setSaving(true);
    try {
      if (editingId) {
        const res = await apiFetch<{ file: MdFileDto }>(`/api/files/${editingId}`, {
          method: "PATCH",
          body: JSON.stringify({ name, content: draftContent }),
        });
        if (!res.ok || !res.data) {
          setError(res.error ?? "Failed to update reference file.");
          return;
        }
        onChange(files.map((f) => (f.id === editingId ? res.data!.file : f)));
      } else {
        const res = await apiFetch<{ file: MdFileDto }>("/api/files", {
          method: "POST",
          body: JSON.stringify({ name, content: draftContent, inLibrary: true }),
        });
        if (!res.ok || !res.data) {
          setError(res.error ?? "Failed to create reference file.");
          return;
        }
        onChange([res.data.file, ...files]);
      }
      closeEditor();
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(file: MdFileDto) {
    setError(null);
    const res = await apiFetch<{ file: MdFileDto }>(`/api/files/${file.id}`, {
      method: "PATCH",
      body: JSON.stringify({ inLibrary: !file.inLibrary }),
    });
    if (!res.ok || !res.data) {
      setError(res.error ?? "Failed to update status.");
      return;
    }
    onChange(files.map((f) => (f.id === file.id ? res.data!.file : f)));
  }

  async function handleDelete(id: string) {
    setError(null);
    const res = await apiFetch(`/api/files/${id}`, { method: "DELETE" });
    if (!res.ok) {
      setError(res.error ?? "Failed to delete file.");
      return;
    }
    onChange(files.filter((f) => f.id !== id));
    if (editingId === id) closeEditor();
  }

  const isEditorOpen = creating || editingId !== null;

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
            <FileText className="h-4 w-4 text-primary" />
            <div>
              <h2 className="text-sm font-semibold">Reference Docs (.md)</h2>
              <p className="text-[11px] text-muted-foreground">
                Active markdown files are automatically included so the AI knows your rules & workflows.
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

          {isEditorOpen ? (
            <form onSubmit={handleSaveEditor} className="space-y-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Filename</label>
                <Input
                  placeholder="workflow.md"
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  autoFocus
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-muted-foreground">Markdown Instructions</label>
                <textarea
                  rows={10}
                  placeholder="# Instructions&#10;&#10;- Step 1: Go to ...&#10;- Always verify ..."
                  value={draftContent}
                  onChange={(e) => setDraftContent(e.target.value)}
                  className="w-full rounded-lg border border-input bg-background p-3 font-mono text-xs leading-relaxed focus:border-primary/50 focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={closeEditor}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" disabled={saving}>
                  {saving ? "Saving..." : editingId ? "Save Changes" : "Add Reference"}
                </Button>
              </div>
            </form>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".md,.markdown,.txt,text/markdown,text/plain"
                  multiple
                  className="hidden"
                  onChange={handleUploadFiles}
                />
                <Button
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={saving}
                >
                  <Upload className="h-3.5 w-3.5" />
                  Upload .md file
                </Button>
                <Button variant="outline" size="sm" onClick={openNewEditor} disabled={saving}>
                  <Plus className="h-3.5 w-3.5" />
                  Write .md note
                </Button>
              </div>

              {files.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border py-10 text-center">
                  <FileText className="mx-auto mb-2 h-7 w-7 text-muted-foreground/60" />
                  <p className="text-sm font-medium">No reference files yet</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Upload a <code>.md</code> file or write a note to guide what the AI should do.
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {files.map((file) => (
                    <div
                      key={file.id}
                      className="flex items-start justify-between gap-3 rounded-xl border border-border px-3.5 py-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-mono text-xs font-semibold">{file.name}</span>
                          <button
                            type="button"
                            onClick={() => void handleToggleActive(file)}
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                              file.inLibrary
                                ? "bg-emerald-500/15 text-emerald-600 hover:bg-emerald-500/25"
                                : "bg-muted text-muted-foreground hover:bg-muted/80"
                            }`}
                          >
                            {file.inLibrary ? "Active" : "Paused"}
                          </button>
                        </div>
                        <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                          {file.content.trim() || "(Empty file)"}
                        </p>
                        <p className="mt-1 text-[10px] text-muted-foreground">
                          {file.content.length.toLocaleString()} chars
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => openEditEditor(file)}
                          title="Edit"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleDelete(file.id)}
                          title="Delete"
                        >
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
      </div>
    </div>
  );
}
