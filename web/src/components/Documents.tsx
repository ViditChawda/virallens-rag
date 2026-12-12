"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle, CheckCircle2, FileText, Loader2, RotateCw, Trash2, Upload, UploadCloud, X,
} from "lucide-react";
import { api, uploadFile, type Doc } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const ACCEPT = ".pdf,.docx,.txt,.md";

const STATUS: Record<Doc["status"], { label: string; className: string }> = {
  queued: { label: "Queued", className: "bg-muted text-muted-foreground" },
  processing: { label: "Processing", className: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300" },
  ready: { label: "Ready", className: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300" },
  failed: { label: "Failed", className: "bg-destructive/10 text-destructive" },
};

export default function Documents({ onClose }: { onClose?: () => void }) {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [pendingName, setPendingName] = useState<string | null>(null); // file being sent right now
  const [dragging, setDragging] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null); // doc getting a new version / retry / delete
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    api<Doc[]>("/documents")
      .then(setDocs)
      .catch((e) => setError(e.message))
      .finally(() => setLoaded(true));
  }, []);

  useEffect(() => { load(); }, [load]);

  // while anything is still being processed, refresh every 3 seconds
  useEffect(() => {
    const busy = docs.some((d) => d.status === "queued" || d.status === "processing");
    if (!busy) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [docs, load]);

  // run an action for one document, with shared error/busy handling
  async function run(id: string | null, action: () => Promise<unknown>) {
    setError("");
    if (id) setBusyId(id);
    try {
      await action();
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      if (id) setBusyId(null);
    }
  }

  // Upload a brand-new document (becomes v1).
  // The row appears as soon as the file is picked, and takes the server's status the moment
  // the upload returns, instead of waiting for the file transfer AND a full list reload.
  async function uploadNew(file: File) {
    setUploading(true);
    setPendingName(file.name);
    await run(null, async () => {
      const created = await uploadFile<{ id: string; name: string; status: Doc["status"]; versionNo: number }>(
        "/documents", file);
      setDocs((prev) => [{
        id: created.id, name: created.name, createdAt: new Date().toISOString(), versionNo: created.versionNo,
        status: created.status, error: null, pages: null, currentVersionNo: null,
      }, ...prev.filter((d) => d.id !== created.id)]);
    });
    setPendingName(null);
    setUploading(false);
    if (inputRef.current) inputRef.current.value = ""; // allow re-uploading the same file
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file && !uploading) uploadNew(file);
  }

  // Upload a NEW VERSION of an existing document (v2, v3, ...)
  function onNewVersion(doc: Doc, e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    run(doc.id, () => uploadFile(`/documents/${doc.id}/versions`, file)).finally(() => { input.value = ""; });
  }

  function onDelete(doc: Doc) {
    if (!confirm(`Delete "${doc.name}"? Answers that cited it will also be removed.`)) return;
    run(doc.id, () => api(`/documents/${doc.id}`, { method: "DELETE" }));
  }

  return (
    <div className="flex h-full flex-col">
      {/* header */}
      <div className="flex h-14 shrink-0 items-center justify-between border-b px-4">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">Documents</h2>
          {docs.length > 0 && <span className="text-xs text-muted-foreground">{docs.length}</span>}
        </div>
        {onClose && (
          <Button variant="ghost" size="icon-sm" className="lg:hidden" onClick={onClose} aria-label="Close documents">
            <X />
          </Button>
        )}
      </div>

      {/* upload drop zone */}
      <div className="shrink-0 p-4 pb-2">
        <label
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cn(
            "flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border border-dashed bg-background px-4 py-5 text-center transition-colors",
            "hover:border-foreground/30 hover:bg-muted/50",
            dragging && "border-primary bg-muted",
            uploading && "pointer-events-none opacity-60",
          )}
        >
          {uploading
            ? <Loader2 className="size-5 animate-spin text-muted-foreground" />
            : <UploadCloud className="size-5 text-muted-foreground" />}
          <span className="text-sm font-medium">{uploading ? "Uploading…" : "Upload a document"}</span>
          <span className="text-xs text-muted-foreground">Drop a file or click · PDF, DOCX, TXT, MD · max 20 MB</span>
          <input ref={inputRef} type="file" accept={ACCEPT} className="hidden" disabled={uploading}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadNew(f); }} />
        </label>
        {error && (
          <p className="mt-2 flex items-start gap-1.5 text-xs text-destructive">
            <AlertCircle className="mt-px size-3.5 shrink-0" /> {error}
          </p>
        )}
      </div>

      {/* list */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        {!loaded ? (
          <div className="space-y-2 pt-2">
            {[0, 1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-muted" />)}
          </div>
        ) : docs.length === 0 && !pendingName ? (
          <p className="pt-6 text-center text-sm text-muted-foreground">
            No documents yet. Upload one to start asking questions.
          </p>
        ) : (
          <ul className="space-y-2 pt-2">
            {pendingName && <UploadingRow name={pendingName} />}
            {docs.map((d) => (
              <DocRow key={d.id} doc={d} busy={busyId === d.id}
                onNewVersion={(e) => onNewVersion(d, e)}
                onRetry={() => run(d.id, () => api(`/documents/${d.id}/retry`, { method: "POST" }))}
                onDelete={() => onDelete(d)} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// placeholder row while the file is still being sent to the server
function UploadingRow({ name }: { name: string }) {
  const ext = name.split(".").pop()?.toUpperCase() ?? "";
  return (
    <li className="rounded-xl border bg-background p-3 shadow-xs">
      <div className="flex items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <FileText className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={name}>{name}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{ext} · v1</p>
        </div>
        <Badge variant="outline" className={cn("shrink-0 gap-1 border-transparent", STATUS.queued.className)}>
          <Loader2 className="size-3 animate-spin" /> Uploading
        </Badge>
      </div>
    </li>
  );
}

function DocRow({ doc: d, busy, onNewVersion, onRetry, onDelete }: {
  doc: Doc;
  busy: boolean;
  onNewVersion: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onRetry: () => void;
  onDelete: () => void;
}) {
  const inProgress = d.status === "queued" || d.status === "processing";
  const status = STATUS[d.status];
  // an older version is still answering while the latest one is processing or failed
  const olderAnswering = d.currentVersionNo !== null && d.currentVersionNo !== d.versionNo;
  const ext = d.name.split(".").pop()?.toUpperCase() ?? "";

  return (
    <li className="group rounded-xl border bg-background p-3 shadow-xs transition-colors hover:border-foreground/20">
      <div className="flex items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <FileText className="size-4" />
        </div>

        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={d.name}>{d.name}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {ext} · v{d.versionNo}{d.pages ? ` · ${d.pages} page${d.pages === 1 ? "" : "s"}` : ""}
          </p>
        </div>

        <Badge variant="outline" className={cn("shrink-0 gap-1 border-transparent", status.className)}>
          {inProgress && <Loader2 className="size-3 animate-spin" />}
          {d.status === "ready" && <CheckCircle2 className="size-3" />}
          {status.label}
        </Badge>
      </div>

      {(d.error || olderAnswering) && (
        <div className="mt-2 space-y-1 pl-12 text-xs">
          {d.error && <p className="text-destructive">{d.error}</p>}
          {olderAnswering && (
            <p className="text-amber-700 dark:text-amber-400">
              Answers still come from v{d.currentVersionNo}
              {inProgress ? ` until v${d.versionNo} is ready` : ""}
            </p>
          )}
        </div>
      )}

      {/* actions */}
      <div className="mt-2 flex items-center gap-1 pl-10">
        <label
          className={cn(
            "inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors",
            inProgress || busy ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-muted hover:text-foreground",
          )}
          title="Upload a new version of this document"
        >
          {busy ? <Loader2 className="size-3 animate-spin" /> : <Upload className="size-3" />}
          New version
          <input type="file" accept={ACCEPT} className="hidden" disabled={inProgress || busy} onChange={onNewVersion} />
        </label>

        {d.status === "failed" && (
          <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={onRetry} disabled={busy}>
            <RotateCw /> Retry
          </Button>
        )}

        <Button variant="ghost" size="icon-xs" disabled={busy} onClick={onDelete} aria-label={`Delete ${d.name}`}
          className="ml-auto text-muted-foreground opacity-0 transition-opacity hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100">
          <Trash2 />
        </Button>
      </div>
    </li>
  );
}
