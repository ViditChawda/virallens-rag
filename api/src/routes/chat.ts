import { Router, type Response } from "express";
import { z } from "zod";
import { prisma } from "../db/prisma.js";
import { requireUser } from "../middleware/requireUser.js";
import { retrieve, type Source } from "../lib/retrieve.js";
import { SYSTEM_PROMPT, buildUserPrompt, standaloneQuestion } from "../lib/prompt.js";
import { groq, ANSWER_MODEL } from "../lib/llm.js";

export const chatRouter = Router();
chatRouter.use(requireUser);

const NOT_FOUND = "I couldn't find this in your documents.";

// what we save and send for each cited source.
// The FULL chunk text: the sentence or table row behind the answer can be anywhere in it.
const toCitation = (s: Source) => ({
    n: s.n, chunkId: s.chunkId, documentId: s.documentId, docName: s.docName,
    versionNo: s.versionNo, pageStart: s.pageStart, pageEnd: s.pageEnd,
    kind: s.kind, snippet: s.content,
});

// Models don't always cite as asked. Seen from gpt-oss: 【1】, 【1†L4-L6】, [1, 2].
// Rewrite all of them to [1] / [1][2], the one format the rest of the app understands.
export function normalizeCitations(text: string): string {
    return text
        .replace(/【\s*(\d+)\s*(?:†[^】]*)?】/g, "[$1]")
        .replace(/\[(\d+(?:\s*,\s*\d+)+)\]/g, (_m, list: string) => list.split(",").map((n) => `[${n.trim()}]`).join(""));
}

// List my conversations
chatRouter.get("/", async (req, res) => {
    const list = await prisma.conversation.findMany({
        where: { userId: req.userId! },
        orderBy: { createdAt: "desc" },
        select: { id: true, title: true, createdAt: true },
    });
    res.json(list);
});

// Start a new conversation
chatRouter.post("/", async (req, res) => {
    const convo = await prisma.conversation.create({ data: { userId: req.userId! } });
    res.status(201).json(convo);
});

// One conversation with its messages (404 if it isn't mine)
chatRouter.get("/:id", async (req, res) => {
    const convo = await prisma.conversation.findFirst({
        where: { id: req.params.id, userId: req.userId! },
        include: { messages: { orderBy: { createdAt: "asc" } } },
    });
    if (!convo) return res.status(404).json({ error: "Conversation not found" });
    res.json(convo);
});

chatRouter.delete("/:id", async (req, res) => {
    await prisma.conversation.deleteMany({ where: { id: req.params.id, userId: req.userId! } });
    res.status(204).end();
});

// Ask a question → answer streams back as Server-Sent Events
chatRouter.post("/:id/messages", async (req, res) => {
    const parsed = z.object({ content: z.string().trim().min(1).max(2000) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Question can't be empty" });
    const question = parsed.data.content;
    const userId = req.userId!;

    const convo = await prisma.conversation.findFirst({
        where: { id: req.params.id, userId },
        include: { messages: { orderBy: { createdAt: "desc" }, take: 6 } }, // recent history
    });
    if (!convo) return res.status(404).json({ error: "Conversation not found" });

    const history = convo.messages.reverse().map((m) => ({ role: m.role, content: m.content }));

    await prisma.message.create({ data: { conversationId: convo.id, userId, role: "user", content: question } });
    if (history.length === 0) {
        await prisma.conversation.update({ where: { id: convo.id }, data: { title: question.slice(0, 60) } });
    }

    // ---- start the SSE stream ----
    res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no", // stop proxies from buffering the stream
    });
    res.flushHeaders();
    const send = (event: string, data: unknown) =>
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    // if the user closes the tab or hits Stop, cancel the LLM call (stops paying for tokens)
    const abort = new AbortController();
    res.on("close", () => { if (!res.writableEnded) abort.abort(); });

    try {
        const searchQuery = await standaloneQuestion(history, question);
        const sources = await retrieve(userId, searchQuery);

        // sources go FIRST, so the UI can show them while the answer streams
        send("sources", sources.map(toCitation));

        // nothing relevant → refuse without calling the LLM
        if (sources.length === 0) {
            const msg = await prisma.message.create({
                data: { conversationId: convo.id, userId, role: "assistant", content: NOT_FOUND, citations: [] },
            });
            send("token", { text: NOT_FOUND });
            send("done", { messageId: msg.id, citations: [] });
            return;
        }

        const stream = await groq.chat.completions.create(
            {
                model: ANSWER_MODEL,
                temperature: 0,
                stream: true,
                messages: [
                    { role: "system", content: SYSTEM_PROMPT },
                    ...history.slice(-4),
                    { role: "user", content: buildUserPrompt(question, sources) },
                ],
            },
            { signal: abort.signal },
        );

        let answer = "";
        for await (const part of stream) {
            const text = part.choices[0]?.delta?.content;
            if (text) {
                answer += text;
                send("token", { text });
            }
        }

        // one citation format for storage and display, then keep only the sources the answer cited
        answer = normalizeCitations(answer);
        const usedNumbers = new Set([...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
        const citations = sources.filter((s) => usedNumbers.has(s.n)).map(toCitation);

        const msg = await prisma.message.create({
            data: { conversationId: convo.id, userId, role: "assistant", content: answer, citations },
        });
        // content: the normalized text replaces what was streamed
        send("done", { messageId: msg.id, citations, content: answer });
    } catch (err) {
        if (abort.signal.aborted) return; // user left: nothing to send
        console.error("chat failed:", err);
        send("error", {
            error: "Something went wrong while answering.",
            // dev only: show the real reason. Never in production.
            detail: process.env.NODE_ENV !== "production" ? String(err) : undefined,
        });
    } finally {
        res.end();
    }
});