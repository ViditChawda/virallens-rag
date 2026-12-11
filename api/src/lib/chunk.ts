import type { Page } from "./parse.js";

export type ChunkData = {
  content: string;
  pageStart: number;
  pageEnd: number;
  kind: "text" | "table";
};

const MAX_CHARS = 1500;      // ~350–400 tokens per chunk
const TABLE_ROWS = 20;       // rows per table chunk
const isTableLine = (l: string) => l.split(" | ").length >= 3; // 3+ columns

export function chunkPages(pages: Page[]): ChunkData[] {
  const chunks: ChunkData[] = [];
  let buf: string[] = [];
  let size = 0;
  let start = 1;
  let end = 1;

  const flush = () => {
    if (buf.length) chunks.push({ content: buf.join("\n"), pageStart: start, pageEnd: end, kind: "text" });
    buf = [];
    size = 0;
  };

  for (const { page, text } of pages) {
    const lines = text.split("\n").filter((l) => l.trim());
    let i = 0;

    while (i < lines.length) {
      // Tables: keep together, split into row groups, repeat the header in every group
      if (isTableLine(lines[i])) {
        const table: string[] = [];
        while (i < lines.length && isTableLine(lines[i])) table.push(lines[i++]);
        flush();
        const [header, ...rows] = table;
        for (let r = 0; r < Math.max(rows.length, 1); r += TABLE_ROWS) {
          chunks.push({
            content: [header, ...rows.slice(r, r + TABLE_ROWS)].join("\n"),
            pageStart: page,
            pageEnd: page,
            kind: "table",
          });
        }
        continue;
      }

      // Normal text: fill up to MAX_CHARS, carry 2 lines of overlap into the next chunk
      const line = lines[i++];
      if (size + line.length > MAX_CHARS && buf.length) {
        const overlap = buf.slice(-2);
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
  flush();
  return chunks;
}