import type { Page } from "./parse.js";

export type ChunkData = {
  content: string;
  pageStart: number;
  pageEnd: number;
  kind: "text" | "table";
};

const MAX_CHARS = 1500;  // ~350–400 tokens per chunk (the embedding model reads ~512 tokens max)
const TABLE_ROWS = 20;   // at most this many rows per table chunk
const OVERLAP_LINES = 2; // text lines repeated at the start of the next chunk

export function chunkPages(pages: Page[]): ChunkData[] {
  const chunks: ChunkData[] = [];

  // ---- text buffer: lines are collected until MAX_CHARS, can continue across pages ----
  let buf: string[] = [];
  let size = 0;
  let start = 1;
  let end = 1;

  const flush = () => {
    if (buf.length) chunks.push({ content: buf.join("\n"), pageStart: start, pageEnd: end, kind: "text" });
    buf = [];
    size = 0;
  };

  for (const { page, blocks } of pages) {
    for (const block of blocks) {
      // ---- tables: never mixed with text; split by rows, header repeated in every chunk ----
      if (block.kind === "table") {
        flush();
        chunks.push(...tableChunks(block.header, block.rows, page));
        continue;
      }

      // ---- text: fill up to MAX_CHARS, carry a little overlap into the next chunk ----
      const lines = block.text.split("\n").filter((l) => l.trim()).flatMap(splitLongLine);
      for (const line of lines) {
        if (size + line.length > MAX_CHARS && buf.length) {
          const overlap = buf.slice(-OVERLAP_LINES);
          const prevEnd = end;
          flush();
          buf = [...overlap];
          size = overlap.join("\n").length;
          start = prevEnd;
        }
        if (buf.length === 0) start = page;
        buf.push(line);
        size += line.length + 1;
        end = page;
      }
    }
  }
  flush();
  return chunks;
}

/**
 * A table → one or more Markdown table chunks. Each chunk repeats the header,
 * so a row like "| Security | 500 | Jan 1 |" still says which column is which.
 */
function tableChunks(header: string[], rows: string[][], page: number): ChunkData[] {
  const cell = (c: string) => c.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
  const toRow = (r: string[]) => `| ${r.map(cell).join(" | ")} |`;
  const head = `${toRow(header)}\n| ${header.map(() => "---").join(" | ")} |`;

  const chunks: ChunkData[] = [];
  let group: string[] = [];
  let size = head.length;
  const push = () => {
    chunks.push({ content: [head, ...group].join("\n"), pageStart: page, pageEnd: page, kind: "table" });
    group = [];
    size = head.length;
  };

  for (const r of rows) {
    const line = toRow(r);
    if (group.length && (group.length >= TABLE_ROWS || size + line.length > MAX_CHARS)) push();
    group.push(line);
    size += line.length + 1;
  }
  if (group.length || chunks.length === 0) push(); // a header-only table still becomes one chunk
  return chunks;
}

/**
 * A single line longer than MAX_CHARS (a long DOCX paragraph, or a TXT file with
 * no line breaks) would become one huge chunk, and the embedding model would only
 * read its start. Split it at sentence ends, then at spaces, then hard.
 */
function splitLongLine(line: string): string[] {
  if (line.length <= MAX_CHARS) return [line];

  // pack pieces greedily into parts of at most MAX_CHARS
  const pack = (pieces: string[], sep: string) => {
    const out: string[] = [];
    let cur = "";
    for (const p of pieces) {
      if (cur && cur.length + sep.length + p.length > MAX_CHARS) { out.push(cur); cur = ""; }
      cur = cur ? cur + sep + p : p;
    }
    if (cur) out.push(cur);
    return out;
  };

  const sentences = line.split(/(?<=[.!?])\s+/);
  return pack(sentences, " ").flatMap((part) => {
    if (part.length <= MAX_CHARS) return [part];
    // one sentence is still too long → pack its words; a giant "word" is cut hard
    const words = part.split(/\s+/).flatMap((w) => w.match(new RegExp(`.{1,${MAX_CHARS}}`, "g")) ?? []);
    return pack(words, " ");
  });
}
