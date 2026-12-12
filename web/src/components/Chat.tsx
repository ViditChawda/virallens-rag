"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowUp, Download, ExternalLink, FileText, FolderOpen, LogOut, Menu, MessageSquare, Plus, Sparkles, Square, Trash2, X,
} from "lucide-react";
import {
  api, citationFileUrl, streamChat, type ChatMessage, type Citation, type Conversation, type User,
} from "@/lib/api";
import { claimFor, highlightPattern, normalizeCitations, splitByPattern, termsFrom } from "@/lib/highlight";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

// pdf.js is big and browser-only: load it the first time someone opens the PDF tab
const PdfPageView = dynamic(() => import("@/components/PdfPageView"), { ssr: false });

// an open citation: the source, plus the answer sentence(s) that cited it (what we highlight)
type OpenSource = { source: Citation; claim: string };

const SUGGESTIONS = [
  "Summarize my most recent document",
  "What are the key dates and deadlines?",
  "List the main requirements mentioned",
];

const pageLabel = (c: Citation) =>
  c.pageStart === c.pageEnd ? `p. ${c.pageStart}` : `pp. ${c.pageStart}–${c.pageEnd}`;

export default function Chat({ user, onLogout, onToggleDocs }: {
  user: User;
  onLogout: () => void;
  onToggleDocs: () => void;
}) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [openSource, setOpenSource] = useState<OpenSource | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false); // conversation list on small screens
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const loadConversations = () => api<Conversation[]>("/conversations").then(setConversations);
  useEffect(() => { loadConversations(); }, []);

  // keep the newest message in view
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);

  async function openConversation(id: string) {
    if (streaming) return;
    const convo = await api<{ messages: ChatMessage[] }>(`/conversations/${id}`);
    setActiveId(id);
    setMessages(convo.messages);
    setOpenSource(null);
    setSidebarOpen(false);
  }

  function newChat() {
    if (streaming) return;
    setActiveId(null);
    setMessages([]);
    setOpenSource(null);
    setSidebarOpen(false);
    inputRef.current?.focus();
  }

  async function deleteConversation(id: string) {
    if (streaming || !confirm("Delete this conversation?")) return;
    await api(`/conversations/${id}`, { method: "DELETE" });
    if (id === activeId) newChat();
    loadConversations();
  }

  // change the last message (the assistant reply being streamed)
  const updateLast = (fn: (m: ChatMessage) => ChatMessage) =>
    setMessages((prev) => [...prev.slice(0, -1), fn(prev[prev.length - 1])]);

  async function ask(question: string) {
    question = question.trim();
    if (!question || streaming) return;

    let id = activeId;
    if (!id) {
      const convo = await api<Conversation>("/conversations", { method: "POST" });
      id = convo.id;
      setActiveId(id);
    }

    setInput("");
    setStreaming(true);
    setOpenSource(null);
    setMessages((prev) => [
      ...prev,
      { role: "user", content: question, citations: [] },
      { role: "assistant", content: "", citations: [], sources: [] }, // filled as tokens arrive
    ]);

    const abort = new AbortController();
    abortRef.current = abort;

    try {
      await streamChat(
        id,
        question,
        {
          sources: (s) => updateLast((m) => ({ ...m, sources: s })),
          token: ({ text }) => updateLast((m) => ({ ...m, content: m.content + text })),
          done: ({ messageId, citations, content }) =>
            updateLast((m) => ({ ...m, id: messageId, citations, content: content ?? m.content })),
          error: ({ error }) => updateLast((m) => ({ ...m, content: m.content || error, error: true })),
        },
        abort.signal,
      );
    } catch (err) {
      if (abort.signal.aborted) updateLast((m) => ({ ...m, content: m.content + " _(stopped)_" }));
      else updateLast((m) => ({ ...m, content: (err as Error).message, error: true }));
    } finally {
      setStreaming(false);
      abortRef.current = null;
      loadConversations(); // picks up the new title
    }
  }

  // Enter sends, Shift+Enter adds a new line
  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      ask(input);
    }
  }

  const activeTitle = conversations.find((c) => c.id === activeId)?.title ?? "New chat";

  return (
    <>
      {/* ───────── left sidebar: conversations ───────── */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-30 bg-black/30 md:hidden" onClick={() => setSidebarOpen(false)} />
      )}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r bg-sidebar transition-transform",
          "md:static md:z-auto md:translate-x-0",
          sidebarOpen ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <div className="flex h-14 shrink-0 items-center gap-2 px-4">
          <div className="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Sparkles className="size-4" />
          </div>
          <span className="font-semibold tracking-tight">DocChat</span>
        </div>

        <div className="px-3">
          <Button variant="outline" className="w-full justify-start gap-2 bg-background" onClick={newChat} disabled={streaming}>
            <Plus /> New chat
          </Button>
        </div>

        <p className="px-4 pt-5 pb-1.5 text-xs font-medium text-muted-foreground">Recent</p>
        <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
          {conversations.length === 0 && (
            <p className="px-2 py-1 text-xs text-muted-foreground">No conversations yet.</p>
          )}
          {conversations.map((c) => (
            <div
              key={c.id}
              className={cn(
                "group flex items-center rounded-lg pr-1 transition-colors",
                c.id === activeId ? "bg-sidebar-accent text-sidebar-accent-foreground" : "hover:bg-sidebar-accent/60",
              )}
            >
              <button onClick={() => openConversation(c.id)}
                className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-sm">
                <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="truncate">{c.title}</span>
              </button>
              <Button variant="ghost" size="icon-xs" aria-label="Delete conversation"
                onClick={() => deleteConversation(c.id)}
                className="text-muted-foreground opacity-0 hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100">
                <Trash2 />
              </Button>
            </div>
          ))}
        </nav>

        {/* user */}
        <div className="flex shrink-0 items-center gap-2 border-t p-3">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium uppercase">
            {user.email[0]}
          </div>
          <span className="min-w-0 flex-1 truncate text-sm" title={user.email}>{user.email}</span>
          <Button variant="ghost" size="icon-sm" onClick={onLogout} aria-label="Log out" title="Log out">
            <LogOut />
          </Button>
        </div>
      </aside>

      {/* ───────── middle: the conversation ───────── */}
      <main className="relative flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
          <Button variant="ghost" size="icon-sm" className="md:hidden" onClick={() => setSidebarOpen(true)} aria-label="Conversations">
            <Menu />
          </Button>
          <h1 className="min-w-0 flex-1 truncate text-sm font-medium">{activeTitle}</h1>
          <Button variant="outline" size="sm" className="lg:hidden" onClick={onToggleDocs}>
            <FolderOpen /> Documents
          </Button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {messages.length === 0 ? (
            <EmptyState onPick={(q) => ask(q)} />
          ) : (
            <div className="mx-auto max-w-3xl space-y-8 px-4 py-8">
              {messages.map((m, i) => (
                <MessageView
                  key={m.id ?? i}
                  message={m}
                  thinking={streaming && i === messages.length - 1 && !m.content}
                  activeSource={openSource?.source ?? null}
                  onCite={(c) => setOpenSource({ source: c, claim: claimFor(m.content, c.n) })}
                />
              ))}
              <div ref={bottomRef} />
            </div>
          )}
        </div>

        {/* composer */}
        <div className="shrink-0 px-4 pb-4">
          <form
            onSubmit={(e) => { e.preventDefault(); ask(input); }}
            className="mx-auto flex max-w-3xl items-end gap-2 rounded-2xl border bg-background p-2 shadow-sm transition-colors focus-within:border-ring"
          >
            <Textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Ask a question about your documents…"
              rows={1}
              className="max-h-40 min-h-9 resize-none border-0 bg-transparent px-2 py-1.5 shadow-none focus-visible:ring-0 dark:bg-transparent"
              disabled={streaming}
            />
            {streaming ? (
              <Button type="button" size="icon" variant="secondary" className="rounded-xl"
                onClick={() => abortRef.current?.abort()} aria-label="Stop">
                <Square className="fill-current" />
              </Button>
            ) : (
              <Button type="submit" size="icon" className="rounded-xl" disabled={!input.trim()} aria-label="Send">
                <ArrowUp />
              </Button>
            )}
          </form>
          <p className="mx-auto mt-2 max-w-3xl text-center text-xs text-muted-foreground">
            Answers come only from your documents, with citations. Check important details.
          </p>
        </div>

        {openSource && (
          <SourcePanel
            key={openSource.source.chunkId}
            source={openSource.source}
            claim={openSource.claim}
            onClose={() => setOpenSource(null)}
          />
        )}
      </main>
    </>
  );
}

function EmptyState({ onPick }: { onPick: (q: string) => void }) {
  return (
    <div className="mx-auto flex h-full max-w-xl flex-col items-center justify-center px-4 text-center">
      <div className="mb-4 flex size-12 items-center justify-center rounded-2xl bg-muted">
        <Sparkles className="size-6" />
      </div>
      <h2 className="text-xl font-semibold tracking-tight">Ask your documents anything</h2>
      <p className="mt-1.5 text-sm text-muted-foreground">
        Upload files on the right, then ask questions. Every answer cites the page it came from.
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        {SUGGESTIONS.map((s) => (
          <button key={s} onClick={() => onPick(s)}
            className="rounded-full border px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
            {s}
          </button>
        ))}
      </div>
    </div>
  );
}

function MessageView({ message, thinking, activeSource, onCite }: {
  message: ChatMessage;
  thinking: boolean;
  activeSource: Citation | null;
  onCite: (c: Citation) => void;
}) {
  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-sm whitespace-pre-wrap text-primary-foreground">
          {message.content}
        </div>
      </div>
    );
  }

  // while streaming, citations aren't final yet, so use the retrieved sources to make [n] clickable
  const pool = message.citations.length ? message.citations : message.sources ?? [];
  const find = (n: number) => pool.find((c) => c.n === n);

  // gpt-oss sometimes cites as 【1】 or 【1†L1-L3】: normalize to [1], then turn [n] into links we render as chips
  const text = normalizeCitations(message.content)
    .replace(/\[(\d+)\]/g, (m, n) => (find(Number(n)) ? `[${n}](#cite-${n})` : m));

  return (
    <div className="flex gap-3">
      <div className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded-lg border",
        message.error ? "border-destructive/30 bg-destructive/10 text-destructive" : "bg-background",
      )}>
        <Sparkles className="size-3.5" />
      </div>

      <div className="min-w-0 flex-1 space-y-3 pt-0.5">
        {thinking ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <span className="flex gap-1">
              {[0, 150, 300].map((d) => (
                <span key={d} className="size-1.5 animate-bounce rounded-full bg-muted-foreground/60"
                  style={{ animationDelay: `${d}ms` }} />
              ))}
            </span>
            Searching your documents…
          </div>
        ) : (
          <div className={cn(
            "text-sm leading-7",
            "[&_p]:my-2 first:[&_p]:mt-0 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_li]:my-0.5",
            "[&_strong]:font-semibold [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[0.85em]",
            "[&_table]:my-3 [&_table]:w-full [&_table]:text-left [&_td]:border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:bg-muted [&_th]:px-2 [&_th]:py-1",
            message.error && "text-destructive",
          )}>
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={{
                a: ({ href, children }) => {
                  // citation links become small buttons that open the source panel
                  if (href?.startsWith("#cite-")) {
                    const cite = find(Number(href.slice(6)));
                    if (cite) {
                      return (
                        <button
                          onClick={() => onCite(cite)}
                          title={`${cite.docName}, ${pageLabel(cite)}`}
                          className={cn(
                            "mx-0.5 inline-flex h-4.5 min-w-4.5 -translate-y-px items-center justify-center rounded-md px-1 align-middle text-[0.7rem] font-medium transition-colors",
                            activeSource?.chunkId === cite.chunkId
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-foreground hover:bg-primary hover:text-primary-foreground",
                          )}
                        >
                          {children}
                        </button>
                      );
                    }
                  }
                  return <a href={href} target="_blank" rel="noreferrer" className="underline underline-offset-4">{children}</a>;
                },
              }}
            >
              {text}
            </ReactMarkdown>
          </div>
        )}

        {message.citations.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {message.citations.map((c) => (
              <button
                key={c.n}
                onClick={() => onCite(c)}
                className={cn(
                  "inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2 py-1 text-xs transition-colors",
                  activeSource?.chunkId === c.chunkId ? "border-primary bg-muted" : "hover:bg-muted",
                )}
              >
                <span className="font-medium">{c.n}</span>
                <FileText className="size-3 shrink-0 text-muted-foreground" />
                <span className="max-w-48 truncate">{c.docName}</span>
                <span className="shrink-0 text-muted-foreground">v{c.versionNo} · {pageLabel(c)}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// rehype plugin: wrap matches inside rendered markdown (e.g. table cells) in <mark>
type HNode = { type: string; value?: string; tagName?: string; properties?: object; children?: HNode[] };
function rehypeMark(re: RegExp | null) {
  return () => (tree: HNode) => {
    if (!re) return;
    const walk = (node: HNode) => {
      if (!node.children) return;
      node.children = node.children.flatMap((child): HNode[] => {
        if (child.type !== "text" || !child.value) {
          walk(child);
          return [child];
        }
        return splitByPattern(child.value, re).map((p) =>
          p.hit
            ? { type: "element", tagName: "mark", properties: {}, children: [{ type: "text", value: p.text }] }
            : { type: "text", value: p.text },
        );
      });
    };
    walk(tree);
  };
}

function SourcePanel({ source, claim, onClose }: { source: Citation; claim: string; onClose: () => void }) {
  const isPdf = /\.pdf$/i.test(source.docName);
  const [tab, setTab] = useState<"text" | "pdf">("text");
  const pattern = useMemo(() => highlightPattern(termsFrom(claim)), [claim]);
  const isTable = source.kind === "table" || (!source.kind && source.snippet.trimStart().startsWith("|"));
  const truncated = !source.kind && source.snippet.length >= 400; // answers saved before full chunks were stored
  const fileUrl = citationFileUrl(source);
  const textRef = useRef<HTMLDivElement>(null);

  // show the first highlighted match, not the top of the chunk
  useEffect(() => {
    if (tab === "text") textRef.current?.querySelector("mark")?.scrollIntoView({ block: "center" });
  }, [tab]);

  return (
    <div className="absolute inset-y-0 right-0 z-20 flex w-full flex-col border-l bg-background shadow-xl sm:w-[30rem]">
      <div className="flex h-14 shrink-0 items-center justify-between border-b px-4">
        <div className="flex items-center gap-2">
          <span className="flex size-5 items-center justify-center rounded-md bg-primary text-[0.7rem] font-medium text-primary-foreground">
            {source.n}
          </span>
          <span className="text-sm font-medium">Source</span>
        </div>
        <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close source">
          <X />
        </Button>
      </div>

      <div className="shrink-0 space-y-3 border-b px-4 py-3">
        <div className="flex items-start gap-2">
          <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <p className="text-sm font-medium break-words">{source.docName}</p>
            <p className="text-xs text-muted-foreground">Version {source.versionNo} · {pageLabel(source)}</p>
          </div>
        </div>
        {isPdf && (
          <div className="flex rounded-lg bg-muted p-0.5 text-xs font-medium">
            {(["text", "pdf"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={cn(
                  "flex-1 rounded-md px-3 py-1.5 transition-colors",
                  tab === t ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t === "text" ? "Cited text" : "Original page"}
              </button>
            ))}
          </div>
        )}
      </div>

      <div ref={textRef} className="min-h-0 flex-1 overflow-y-auto p-4">
        {tab === "pdf" ? (
          <PdfPageView url={fileUrl} pageStart={source.pageStart} pageEnd={source.pageEnd} pattern={pattern} />
        ) : isTable ? (
          <div className="source-text overflow-x-auto text-xs [&_table]:w-full [&_td]:border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:bg-muted [&_th]:px-2 [&_th]:py-1 [&_th]:text-left">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              rehypePlugins={[rehypeMark(pattern)] as unknown as React.ComponentProps<typeof ReactMarkdown>["rehypePlugins"]}
            >
              {source.snippet}
            </ReactMarkdown>
          </div>
        ) : (
          <blockquote className="source-text rounded-lg border-l-2 border-primary bg-muted/50 p-3 text-sm leading-6 whitespace-pre-wrap text-foreground/90">
            {splitByPattern(source.snippet, pattern).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : p.text))}
            {truncated && <span className="text-muted-foreground"> …</span>}
          </blockquote>
        )}
        {tab === "text" && pattern && (
          <p className="mt-3 text-xs text-muted-foreground">Highlighted: words and numbers from the answer that cite this source.</p>
        )}
      </div>

      <div className="shrink-0 border-t px-4 py-2.5">
        <a
          href={isPdf ? `${fileUrl}#page=${source.pageStart}` : fileUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          {isPdf ? <ExternalLink className="size-3.5" /> : <Download className="size-3.5" />}
          {isPdf ? `Open page ${source.pageStart} in a new tab` : "Download the original file"}
        </a>
      </div>
    </div>
  );
}
