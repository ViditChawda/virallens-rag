const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "/api";

// The original file of the version a citation came from (owner-checked by the API)
export const citationFileUrl = (c: { documentId: string; versionNo: number }) =>
  `${API_URL}/documents/${c.documentId}/versions/${c.versionNo}/file`;

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: "include", // send/receive the session cookie
    headers: { "Content-Type": "application/json", ...init.headers },
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? "Request failed");
  return body as T;
}

export async function uploadFile<T>(path: string, file: File): Promise<T> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(`${API_URL}${path}`, {
    method: "POST",
    body: form,               // the browser sets the multipart Content-Type itself
    credentials: "include",
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? "Upload failed");
  return body as T;
}

export type Doc = {
  id: string;
  name: string;
  createdAt: string;
  versionNo: number;
  status: "queued" | "processing" | "ready" | "failed";
  error: string | null;
  pages: number | null;
  currentVersionNo: number | null; // the version that answers questions (null = none ready yet)
};

export type User = { id: string; email: string };

export type Citation = {
  n: number;
  chunkId: string;
  documentId: string;
  docName: string;
  versionNo: number;
  pageStart: number;
  pageEnd: number;
  kind?: "text" | "table"; // missing on answers saved before it was added
  snippet: string;         // the cited chunk (older answers: first 400 characters)
};

export type ChatMessage = {
  id?: string;
  role: "user" | "assistant";
  content: string;
  citations: Citation[];
  sources?: Citation[]; // what was retrieved (arrives before the answer)
  error?: boolean;
};

export type Conversation = { id: string; title: string; createdAt: string };

type Handlers = {
  sources?: (s: Citation[]) => void;
  token?: (t: { text: string }) => void;
done?: (d: { messageId: string; citations: Citation[]; content?: string }) => void;
  error?: (e: { error: string }) => void;
};

// POST a question and read the Server-Sent Events stream as it arrives
export async function streamChat(conversationId: string, content: string, on: Handlers, signal: AbortSignal) {
  const res = await fetch(`${API_URL}/conversations/${conversationId}/messages`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
    signal, // lets the Stop button cancel it
  });
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? "Request failed");
  }

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;

    // events are separated by a blank line ("\n\n"); a chunk can hold several, or half of one
    let end: number;
    while ((end = buffer.indexOf("\n\n")) !== -1) {
      const raw = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);

      let event = "message";
      let data = "";
      for (const line of raw.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      const payload = data ? JSON.parse(data) : null;
      (on as Record<string, ((p: unknown) => void) | undefined>)[event]?.(payload);
    }
  }
}