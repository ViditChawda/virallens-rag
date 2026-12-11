import { prisma } from "../db/prisma.js";
import { embedQuery, toPgVector } from "./embed.js";

const CANDIDATES = 20;      // how many each search returns
const TOP_K = 6;            // how many sources go to the LLM
const MIN_SIMILARITY = 0.5; // below this, a vector match counts as "not relevant" (tune it!)

type Row = {
  id: string; document_id: string; doc_name: string; version_no: number;
  page_start: number; page_end: number; kind: string; content: string; similarity: number;
};

export type Source = {
  n: number; chunkId: string; documentId: string; docName: string; versionNo: number;
  pageStart: number; pageEnd: number; kind: string; content: string;
};

export async function retrieve(userId: string, question: string): Promise<Source[]> {
  const v = toPgVector(await embedQuery(question));

  // 1) MEANING search: nearest vectors. Only MY chunks, only CURRENT + READY versions.
  const byVector = await prisma.$queryRaw<Row[]>`
    SELECT c.id, c.document_id, d.name AS doc_name, dv.version_no, c.page_start, c.page_end,
           c.kind::text AS kind, c.content, 1 - (c.embedding <=> ${v}::vector) AS similarity
    FROM chunks c
    JOIN document_versions dv ON dv.id = c.version_id
    JOIN documents d ON d.id = c.document_id
    WHERE c.user_id = ${userId}::uuid AND dv.is_current AND dv.status = 'ready'
      AND c.embedding IS NOT NULL
    ORDER BY c.embedding <=> ${v}::vector
    LIMIT ${CANDIDATES}`;

  // 2) KEYWORD search: exact words (clause numbers, names, IDs). Same filters.
  const byKeyword = await prisma.$queryRaw<Row[]>`
    SELECT c.id, c.document_id, d.name AS doc_name, dv.version_no, c.page_start, c.page_end,
           c.kind::text AS kind, c.content, 1 - (c.embedding <=> ${v}::vector) AS similarity
    FROM chunks c
    JOIN document_versions dv ON dv.id = c.version_id
    JOIN documents d ON d.id = c.document_id
    WHERE c.user_id = ${userId}::uuid AND dv.is_current AND dv.status = 'ready'
      AND c.tsv @@ websearch_to_tsquery('english', ${question}::text)
    ORDER BY ts_rank(c.tsv, websearch_to_tsquery('english', ${question}::text)) DESC
    LIMIT ${CANDIDATES}`;

  // 3) MERGE with Reciprocal Rank Fusion: score = sum of 1 / (60 + rank) across both lists
  const merged = new Map<string, { row: Row; score: number; keywordHit: boolean }>();
  const add = (rows: Row[], keywordHit: boolean) =>
    rows.forEach((row, rank) => {
      const e = merged.get(row.id) ?? { row, score: 0, keywordHit: false };
      e.score += 1 / (60 + rank + 1);
      e.keywordHit ||= keywordHit;
      merged.set(row.id, e);
    });
  add(byVector, false);
  add(byKeyword, true);

  // 4) RELEVANCE GATE: keep a chunk only if it matched the keywords or is close enough in meaning
  return [...merged.values()]
    .filter((e) => e.keywordHit || Number(e.row.similarity) >= MIN_SIMILARITY)
    .sort((a, b) => b.score - a.score)
    .slice(0, TOP_K)
    .map((e, i) => ({
      n: i + 1, // the [1], [2]... number the LLM will cite
      chunkId: e.row.id,
      documentId: e.row.document_id,
      docName: e.row.doc_name,
      versionNo: e.row.version_no,
      pageStart: e.row.page_start,
      pageEnd: e.row.page_end,
      kind: e.row.kind,
      content: e.row.content,
    }));
}