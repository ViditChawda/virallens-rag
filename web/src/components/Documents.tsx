"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, uploadFile, type Doc } from "@/lib/api";

const STATUS_STYLE: Record<Doc["status"], string> = {
  queued: "bg-gray-100 text-gray-700",
  processing: "bg-amber-100 text-amber-800",
  ready: "bg-green-100 text-green-800",
  failed: "bg-red-100 text-red-800",
};

export default function Documents() {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    api<Doc[]>("/documents").then(setDocs).catch((e) => setError(e.message));
  }, []);

  useEffect(() => { load(); }, [load]);

  // while anything is still being processed, refresh every 3 seconds
  useEffect(() => {
    const busy = docs.some((d) => d.status === "queued" || d.status === "processing");
    if (!busy) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [docs, load]);

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError("");
    setUploading(true);
    try {
      await uploadFile("/documents", file);
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = ""; // allow re-uploading the same file
    }
  }

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Your documents</h2>
        <label className="cursor-pointer rounded-md bg-black px-3 py-1.5 text-sm text-white">
          {uploading ? "Uploading..." : "Upload"}
          <input ref={inputRef} type="file" accept=".pdf,.docx,.txt,.md"
            className="hidden" onChange={onFile} disabled={uploading} />
        </label>
      </div>

      {error && <p className="text-sm text-red-600">{error}</p>}

      {docs.length === 0 ? (
        <p className="text-sm text-gray-500">No documents yet. Upload a PDF, DOCX, TXT or MD file.</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {docs.map((d) => (
            <li key={d.id} className="flex items-center justify-between px-4 py-3">
              <div>
                <p className="font-medium">{d.name}</p>
                <p className="text-xs text-gray-500">
                  v{d.versionNo}{d.pages ? ` · ${d.pages} pages` : ""}
                  {d.error ? ` · ${d.error}` : ""}
                </p>
              </div>
              <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_STYLE[d.status]}`}>
                {d.status}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}