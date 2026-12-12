# Chat With Your Documents

Upload PDFs, Word files and text files, then ask questions about them. Every answer is built only from your documents. Each claim carries a numbered citation that opens the exact passage, with the matching words highlighted. For PDFs it can also open the original page.

**Live demo:** https://184-197-46-203.sslip.io (create an account with any email; nothing is sent to it)

**Stack:** TypeScript throughout. Next.js 16 + Tailwind CSS frontend, Express 5 backend, PostgreSQL 16 with pgvector, Prisma 7. Embeddings run locally (bge-small); answers come from Groq (`gpt-oss-120b`).

---

## Contents

- [Features](#features)
- [How to run it](#how-to-run-it)
- [How it works](#how-it-works)
- [Decisions and trade-offs](#decisions-and-trade-offs)
- [What I chose not to build, and why](#what-i-chose-not-to-build-and-why)
- [The biggest risks](#the-biggest-risks)
- [Project layout](#project-layout)

---

## Features

- **Accounts.** Sign up, log in and log out. The session lives in an HttpOnly cookie. Every query is filtered by the signed-in user, so nobody can see or search anyone else's documents.
- **Upload** PDF, DOCX, TXT and MD files up to 20 MB. Processing runs in the background, and the list shows *queued → processing → ready / failed*. A failed file can be retried.
- **Tables.** The PDF parser rebuilds tables from text positions, including tables that continue across pages. Tables are stored as Markdown with the header repeated in every chunk, so a row like `| Q3 | 4.2 |` still knows its column names.
- **New versions.** You can upload a new version of a document. The old version keeps answering until the new one is fully processed. After that, only the newest version is searched.
- **Grounded answers.** The model may answer only from the retrieved passages. When nothing relevant is found, it says *"I couldn't find this in your documents."* and the language model is never called.
- **Citations.** Each answer streams in with `[1]`, `[2]` markers. Clicking one opens a side panel with the whole cited passage and the words behind the claim highlighted. For PDFs, an *Original page* tab renders the real page with the same highlights.
- **Delete means gone.** Deleting a document removes the file from disk, every version, every chunk and embedding, and the text of any answer that cited it.
- **Conversations** are saved. Follow-up questions ("what about 2025?") are rewritten into standalone questions before searching.

---

## How to run it

### Option A: one command with Docker (recommended)

You need Docker Desktop (or Docker Engine with Compose) and a free [Groq API key](https://console.groq.com/keys).

```bash
git clone <this-repo-url> virallens-rag
cd virallens-rag
cp .env.example .env        # then edit .env: set GROQ_API_KEY, DB_PASSWORD and JWT_SECRET
docker compose -f docker-compose.prod.yml up -d --build
```

Open **https://localhost**. Caddy uses a self-signed certificate for `localhost`, so the browser shows a warning once. Accept it to continue.

| `.env` variable | What it is |
|---|---|
| `DOMAIN` | `localhost` locally. On a server, a domain that points to it, for example `1-2-3-4.sslip.io` for IP 1.2.3.4. Caddy then gets a real HTTPS certificate automatically. |
| `DB_PASSWORD` | Any password. Postgres reads it only when the database volume is **first** created. |
| `JWT_SECRET` | Any long random string; it signs session cookies. |
| `GROQ_API_KEY` | Your Groq key. |

The first upload takes a little longer because the API downloads the embedding model (about 35 MB) once.

To stop, run `docker compose -f docker-compose.prod.yml down`. Adding `-v` also deletes all data.

### Option B: development mode (hot reload)

You need Node.js 22 or later and Docker for Postgres.

```bash
# 1. Database (Postgres + pgvector on localhost:5433)
docker compose up -d

# 2. API on http://localhost:4000
cd api
cp .env.example .env         # set GROQ_API_KEY and JWT_SECRET
npm install
npx prisma migrate deploy    # create the tables
npx prisma generate
npm run dev

# 3. Web on http://localhost:3000 (in a second terminal)
cd web
echo "NEXT_PUBLIC_API_URL=http://localhost:4000" > .env.local
npm install
npm run dev
```

Open **http://localhost:3000**.

### Deploying to a server

The live demo is one AWS EC2 `t3.small` (Ubuntu, 2 GB RAM plus 2 GB swap) running Option A:

1. Open ports 80 and 443 to everyone, and port 22 to your own IP only.
2. Install Docker, clone the repo and create `.env` with `DOMAIN=<elastic-ip-with-dashes>.sslip.io`.
3. Run `docker compose -f docker-compose.prod.yml up -d --build`.

To update it later: `git pull && docker compose -f docker-compose.prod.yml up -d --build`.

---

## How it works

```
Browser ──HTTPS──▶ Caddy ──┬── /api/* ──▶ Express API ──▶ Postgres + pgvector
                           └── /*     ──▶ Next.js          │
                                                           ├─▶ local embedding model (bge-small)
                                                           └─▶ Groq (answer generation)
```

Caddy puts the frontend and the API on **one domain**. The session cookie is then first-party and can stay `HttpOnly` and `SameSite=Lax`, with no cross-site cookie setup.

### Ingestion (upload → searchable)

1. **Store.** Multer saves the file under `uploads/<userId>/<random-uuid>.<ext>`. The user's file name is never used as a path. A `DocumentVersion` row is created with status `queued`, and the request returns immediately.
2. **Parse** ([api/src/lib/parse.ts](api/src/lib/parse.ts)).
   - **PDF:** pdf.js returns text pieces with x/y positions. These are grouped into lines, the lines are split at wide gaps, and regions of aligned columns become tables. The parser rejects things that only look like tables: bullet lists, two-column page layouts and code with aligned comments. Running headers and footers that repeat on at least half the pages are removed.
   - **DOCX:** mammoth converts the file to HTML; `<table>` elements become tables and everything else becomes text.
   - **TXT/MD:** read as-is.
3. **Chunk** ([api/src/lib/chunk.ts](api/src/lib/chunk.ts)). Text is packed into chunks of about 1,500 characters with 2 lines of overlap, and every chunk keeps its page range. Tables are never mixed with text: they are split every 20 rows, and each chunk repeats the header.
4. **Embed** ([api/src/lib/embed.ts](api/src/lib/embed.ts)). Each chunk, prefixed with the document name, goes through `bge-small-en-v1.5` (384 dimensions, quantised, on the CPU).
5. **Commit.** One transaction inserts the chunks and vectors and marks this version `ready` and current. A version that finishes late never replaces a newer one.

Unfinished ingestions are resumed when the server restarts.

### Answering a question

1. **Rewrite.** A follow-up question is turned into a standalone question by a small, fast model (`gpt-oss-20b`).
2. **Hybrid retrieval** ([api/src/lib/retrieve.ts](api/src/lib/retrieve.ts)). Two searches run over the user's own chunks, limited to *current* and *ready* versions:
   - a **vector** search (pgvector, HNSW, cosine): matches meaning
   - a **keyword** search (Postgres full-text, GIN): matches exact words such as invoice numbers, clause IDs and names

   The two lists are merged with Reciprocal Rank Fusion. A **relevance gate** then drops chunks that neither matched a keyword nor reached a similarity of 0.5. The top 6 become sources `[1]`…`[6]`.
3. **No sources means no model call.** The user gets *"I couldn't find this in your documents."*
4. **Generate** ([api/src/lib/prompt.ts](api/src/lib/prompt.ts)). `gpt-oss-120b` runs at temperature 0. The prompt tells it to cite every factual sentence, to refuse rather than guess, to point out conflicting sources, and to copy numbers exactly. Each source is wrapped in a `<source>` tag and treated as untrusted data, which defends against instructions hidden inside documents.
5. **Stream.** Sources are sent first, then the answer token by token over Server-Sent Events. If the user closes the tab, the call to the model is cancelled.
6. **Keep only what was cited.** Citation formats are normalised (the model sometimes writes `【1】` or `[1, 2]`). Only the sources the answer actually cites are saved with the message.

### Citations in the UI

Clicking `[n]` opens a panel. The *Cited text* tab shows the full chunk. The sentences in the answer that carry `[n]` are reduced to key terms (numbers, IDs, acronyms and longer words), and those terms are highlighted in the chunk. For PDFs, *Original page* renders the cited page with `react-pdf` and highlights the same terms on the real page. The file comes from an owner-checked endpoint (`GET /documents/:id/versions/:n/file`) that serves the **exact version** the answer was built from.

---

## Decisions and trade-offs

| Decision | Why | Cost |
|---|---|---|
| **Refuse rather than guess.** A similarity threshold, the model is skipped when nothing passes it, and the prompt says "say you don't know". | "A wrong answer is worse than no answer." | Some answerable questions get refused when the wording differs a lot from the document. The 0.5 threshold was tuned by hand on a few documents. |
| **Hybrid search** (vector + keyword) | Embeddings alone miss exact tokens such as `HF-1037` or `§4.2`; keywords alone miss paraphrases. | Two queries per question (a few ms on this scale). |
| **Postgres + pgvector** instead of a vector database | One database for users, documents, chunks and vectors. Ownership filters and cascading deletes run in the same SQL. | Doesn't scale like a dedicated vector store, which isn't needed here. |
| **Local embeddings** (bge-small, CPU) | Free, and document text is never sent anywhere just to be indexed. | Slow on big files. A 142-page PDF (about 1,600 chunks) takes roughly 2–4 minutes on a small server. A hosted embedding API would take seconds. |
| **Custom table-aware PDF parser** | "Long PDFs full of tables." Generic text extraction flattens tables into unreadable runs of numbers. | Heuristics: unusual layouts can still be misread. No OCR. |
| **Versions kept, only the newest searched** | Old answers keep valid citations to the version they used, and the old version keeps answering until the new one is ready. | Old versions use storage until the document is deleted. |
| **Hard delete, including answers that cited the document** | "When I delete something, I expect it to be gone." Removing the file but leaving quoted text in chat history would leak it. | Old conversations show *"Answer removed because a source document was deleted."* |
| **One domain behind Caddy** | Keeps the session cookie first-party, HttpOnly and SameSite=Lax. Automatic HTTPS. Streams SSE without buffering. | Frontend and API are deployed together instead of separately (for example on Vercel and Render). |

---

## What I chose not to build, and why

With 48 hours, I spent the time on what the brief says matters most: answers that are right or honestly refused, citations you can check, private documents, versions, tables and real deletion. These were left out on purpose:

| Not built | Why not |
|---|---|
| **OCR for scanned PDFs and text inside images** | It needs a vision model or a heavy OCR engine, which is slow on a small CPU, and OCR mistakes in numbers would produce confident wrong answers. Scanned files fail with a clear message ("No readable text found…") instead of being answered badly. |
| **A separate job queue (Redis/BullMQ) and progress bar** | One more service to run and deploy for a single-user demo. Ingestion runs in the background inside the API, statuses are shown, and unfinished jobs resume after a restart. That's enough at this scale; a queue is the first thing to add next (see the risks). |
| **Page numbers for Word files** | DOCX files have no fixed pages: the page layout only exists when Word renders them. Guessing page numbers would make citations point to the wrong place, so DOCX citations point to the passage itself. |
| **Choosing which documents a chat searches** | Useful, but every question already searches only the user's own current documents, and citations show which document each claim came from. It adds UI and state without improving answer correctness. |
| **Password reset, email verification, rate limiting, account deletion** | Standard account features with no bearing on the core question (can I trust the answer and where it came from?). Passwords are hashed with bcrypt and sessions use HttpOnly cookies; the rest needs an email service and is routine to add. |
| **An automated test suite** | Time went into the parser and retrieval, which change most. Behaviour was checked with scripted API calls (another user gets 404, a logged-out user gets 401, citations are saved, delete cascades) and real long PDFs. Tests for the parser and retrieval are the next step. |

---

## The biggest risks

Most serious first:

1. **A confident wrong answer.** This is the product's core risk: "a wrong answer is worse than no answer". The model can misread a correctly retrieved table, or merge two similar rows. *Mitigations:* temperature 0; sources only; citations on every sentence; refusing when nothing is relevant; and highlighting, so a wrong number is quick to spot. *Not covered:* there's no automatic check that each cited passage really supports its sentence. That check would be the next safeguard.
2. **Documents are not fully private.** Embeddings are made on the app's own server, but the passages retrieved for each question, and the question itself, are sent to Groq to write the answer. For truly confidential documents, a user may not accept that. *Fix:* a self-hosted model, or a provider with a signed no-retention agreement, and saying this clearly in the product.
3. **Missed answers from complex PDFs.** The table parser is heuristic. Rotated tables, merged cells or scanned pages can be chunked badly, and the app then says "I couldn't find this" even though the answer is in the file. That's safe, but it erodes trust. A hand-tuned similarity threshold (0.5) can also refuse questions that are worded very differently from the text.
4. **Large uploads slow everything down.** Embedding runs on the same small CPU that serves chat. A 142-page PDF takes 2–4 minutes, and two at once make chat slow for everyone. *Fix:* a queue with one worker plus a page limit, or a hosted embedding API (seconds instead of minutes).

---

## Project layout

```
.
├── docker-compose.yml        # dev: Postgres + pgvector only
├── docker-compose.prod.yml   # full stack: db, api, web, caddy
├── Caddyfile                 # HTTPS + /api → api:4000, everything else → web:3000
├── api/                      # Express + Prisma
│   ├── prisma/               # schema + SQL migrations (vector, tsvector, HNSW/GIN indexes)
│   └── src/
│       ├── routes/           # auth, documents (upload, versions, file, retry, delete), chat (SSE)
│       ├── lib/              # parse, chunk, embed, ingest, retrieve, prompt, llm
│       └── middleware/       # requireUser (JWT cookie → req.userId)
└── web/                      # Next.js + Tailwind + shadcn/ui
    └── src/
        ├── app/              # pages: chat, login, signup
        ├── components/       # Chat, Documents, PdfPageView, AuthForm
        └── lib/              # API client, citation highlighting
```
