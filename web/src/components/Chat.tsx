"use client";

import { useEffect, useRef, useState } from "react";
import { api, streamChat, type ChatMessage, type Citation, type Conversation } from "@/lib/api";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export default function Chat() {
    const [conversations, setConversations] = useState<Conversation[]>([]);
    const [activeId, setActiveId] = useState<string | null>(null);
    const [messages, setMessages] = useState<ChatMessage[]>([]);
    const [input, setInput] = useState("");
    const [streaming, setStreaming] = useState(false);
    const [openSource, setOpenSource] = useState<Citation | null>(null);
    const abortRef = useRef<AbortController | null>(null);
    const bottomRef = useRef<HTMLDivElement>(null);

    // gpt-oss sometimes cites as 【1†L1-L3】 instead of [1]. Normalize to [1].
    const normalizeCitations = (text: string) => text.replace(/【(\d+)†[^】]*】/g, "[$1]");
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
    }

    function newChat() {
        if (streaming) return;
        setActiveId(null);
        setMessages([]);
        setOpenSource(null);
    }

    // change the last message (the assistant reply being streamed)
    const updateLast = (fn: (m: ChatMessage) => ChatMessage) =>
        setMessages((prev) => [...prev.slice(0, -1), fn(prev[prev.length - 1])]);

    async function send(e: React.FormEvent) {
        e.preventDefault();
        const question = input.trim();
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
            if (abort.signal.aborted) updateLast((m) => ({ ...m, content: m.content + " (stopped)" }));
            else updateLast((m) => ({ ...m, content: (err as Error).message, error: true }));
        } finally {
            setStreaming(false);
            abortRef.current = null;
            loadConversations(); // picks up the new title
        }
    }

    return (
        <div className="flex h-[calc(100vh-8rem)] gap-4">
            {/* conversation list */}
            <aside className="w-48 shrink-0 space-y-1 overflow-y-auto">
                <button onClick={newChat} className="mb-2 w-full rounded-md border px-3 py-1.5 text-sm">
                    + New chat
                </button>
                {conversations.map((c) => (
                    <button
                        key={c.id}
                        onClick={() => openConversation(c.id)}
                        className={`block w-full truncate rounded px-2 py-1 text-left text-sm ${c.id === activeId ? "bg-gray-200" : "hover:bg-gray-100"
                            }`}
                    >
                        {c.title}
                    </button>
                ))}
            </aside>

            {/* messages + input */}
            <section className="flex flex-1 flex-col rounded-lg border">
                <div className="flex-1 space-y-4 overflow-y-auto p-4">
                    {messages.length === 0 && (
                        <p className="text-sm text-gray-500">Ask a question about your documents.</p>
                    )}
                    {messages.map((m, i) => (
                        <MessageBubble
                            key={m.id ?? i}
                            message={m}
                            thinking={streaming && i === messages.length - 1 && !m.content}
                            onCite={setOpenSource}
                        />
                    ))}
                    <div ref={bottomRef} />
                </div>

                {openSource && <SourcePanel source={openSource} onClose={() => setOpenSource(null)} />}

                <form onSubmit={send} className="flex gap-2 border-t p-3">
                    <input
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        placeholder="Ask about your documents..."
                        className="flex-1 rounded-md border px-3 py-2"
                        disabled={streaming}
                    />
                    {streaming ? (
                        <button type="button" onClick={() => abortRef.current?.abort()} className="rounded-md border px-4">
                            Stop
                        </button>
                    ) : (
                        <button className="rounded-md bg-black px-4 text-white">Send</button>
                    )}
                </form>
            </section>
        </div>
    );
}

function MessageBubble({
    message, thinking, onCite,
}: { message: ChatMessage; thinking: boolean; onCite: (c: Citation) => void }) {
    if (message.role === "user") {
        return (
            <div className="ml-auto max-w-[80%] rounded-lg bg-black px-3 py-2 text-white">{message.content}</div>
        );
    }

    // while streaming, citations aren't final yet, so use the retrieved sources to make [n] clickable
    const pool = message.citations.length ? message.citations : message.sources ?? [];
    const find = (n: number) => pool.find((c) => c.n === n);

    // split "...60 days [1]." into text and [1] parts
    const text = message.content
        .replace(/【(\d+)†[^】]*】/g, "[$1]")
        .replace(/\[(\d+)\]/g, (m, n) => (find(Number(n)) ? `[${n}](#cite-${n})` : m));

    return (
        <div className="max-w-[90%] space-y-2">
            <div
                className={`rounded-lg px-3 py-2 text-sm leading-relaxed
          [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5 [&_p]:my-1
          [&_table]:my-2 [&_td]:border [&_td]:px-2 [&_th]:border [&_th]:px-2
          ${message.error ? "bg-red-50 text-red-700" : "bg-gray-100"}`}
            >
                {thinking && <span className="text-gray-500">Searching your documents...</span>}
                <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={{
                        a: ({ href, children }) => {
                            // our citation links become buttons that open the source panel
                            if (href?.startsWith("#cite-")) {
                                const cite = find(Number(href.slice(6)));
                                if (cite) {
                                    return (
                                        <button
                                            onClick={() => onCite(cite)}
                                            className="mx-0.5 rounded bg-blue-100 px-1 text-xs font-medium text-blue-800 hover:bg-blue-200"
                                            title={`${cite.docName}, p. ${cite.pageStart}`}
                                        >
                                            {children}
                                        </button>
                                    );
                                }
                            }
                            return <a href={href} target="_blank" rel="noreferrer" className="underline">{children}</a>;
                        },
                    }}
                >
                    {text}
                </ReactMarkdown>
            </div>

            {message.citations.length > 0 && (
                <div className="flex flex-wrap gap-1">
                    {message.citations.map((c) => (
                        <button
                            key={c.n}
                            onClick={() => onCite(c)}
                            className="rounded-full border px-2 py-0.5 text-xs text-gray-700 hover:bg-gray-50"
                        >
                            [{c.n}] {c.docName} · v{c.versionNo} · p.{c.pageStart}
                            {c.pageEnd !== c.pageStart ? `–${c.pageEnd}` : ""}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}

function SourcePanel({ source, onClose }: { source: Citation; onClose: () => void }) {
    return (
        <div className="border-t bg-blue-50 p-3 text-sm">
            <div className="mb-1 flex items-center justify-between">
                <p className="font-medium">
                    [{source.n}] {source.docName} · version {source.versionNo} · page {source.pageStart}
                    {source.pageEnd !== source.pageStart ? `–${source.pageEnd}` : ""}
                </p>
                <button onClick={onClose} className="text-gray-500 hover:text-black">✕</button>
            </div>
            <p className="max-h-40 overflow-y-auto whitespace-pre-wrap text-gray-700">{source.snippet}</p>
        </div>
    );
}