import { readFile } from "node:fs/promises";
import path from "node:path";
import mammoth from "mammoth";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

// A page is a list of blocks: plain text, or a table with a header row and data rows.
// The parser decides what is a table, so the chunker never has to guess.
export type Block =
  | { kind: "text"; text: string }
  | { kind: "table"; header: string[]; rows: string[][] };

export type Page = { page: number; blocks: Block[] };

/** All readable text on a page (used to detect empty / scanned files). */
export function pageText(p: Page): string {
  return p.blocks
    .map((b) => (b.kind === "text" ? b.text : [b.header, ...b.rows].map((r) => r.join(" ")).join("\n")))
    .join("\n");
}

export async function parseFile(filePath: string): Promise<Page[]> {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".pdf") return parsePdf(filePath);
  if (ext === ".docx") return parseDocx(filePath);
  // .txt / .md
  return [{ page: 1, blocks: [{ kind: "text", text: await readFile(filePath, "utf8") }] }];
}

// ═════════════════════════════════════════════════════════════════════════════
// PDF
// A PDF has no lines, paragraphs or tables: only pieces of text at (x, y) positions.
// We rebuild:  pieces → lines → segments (runs of text with no big gap) → tables / text.
// ═════════════════════════════════════════════════════════════════════════════

type Piece = { x: number; end: number; str: string };
type Segment = { x: number; end: number; text: string };
type Line = { y: number; size: number; segments: Segment[] };

const SAME_LINE = 2; // pieces within 2 units of the same y are on one line

async function parsePdf(filePath: string): Promise<Page[]> {
  const data = new Uint8Array(await readFile(filePath));
  const pdf = await getDocument({ data, useSystemFonts: true }).promise;
  const pages: Page[] = [];
  let prevTable: Extract<Block, { kind: "table" }> | null = null; // last table on the previous page

  for (let i = 1; i <= pdf.numPages; i++) {
    // Parsing runs on the same thread that serves requests: give waiting requests
    // (the document list, chat) a turn between pages instead of after the whole file.
    await new Promise((resolve) => setImmediate(resolve));
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();

    const pieces: (Piece & { y: number; size: number })[] = [];
    for (const item of content.items) {
      if (!("str" in item) || !item.str.trim()) continue; // skip markers and whitespace-only pieces
      const [, , , d, x, y] = item.transform;
      pieces.push({ x, y, end: x + item.width, str: item.str, size: item.height || Math.abs(d) || 10 });
    }

    const blocks = toBlocks(buildLines(pieces));

    // A table that continues from the previous page usually has no header row on this page.
    // If this page STARTS with a table with the same number of columns, reuse the old header.
    const first = blocks.findIndex((b) => b.kind === "table");
    const textBefore = blocks.slice(0, Math.max(first, 0)).reduce(
      (n, b) => n + (b.kind === "text" ? b.text.split("\n").length : 99), 0);
    if (first !== -1 && prevTable && textBefore <= 2) {
      const t = blocks[first] as Extract<Block, { kind: "table" }>;
      const sameShape = t.header.length === prevTable.header.length;
      const repeatsHeader = t.header.join("|") === prevTable.header.join("|");
      if (sameShape && !repeatsHeader) blocks[first] = { kind: "table", header: prevTable.header, rows: [t.header, ...t.rows] };
    }
    const last = blocks[blocks.length - 1];
    prevTable = last?.kind === "table" ? last : null;

    pages.push({ page: i, blocks });
  }
  return removeRepeatedLines(pages);
}

/**
 * Running headers/footers ("Page 3 of 8", "Company Confidential") repeat on most pages
 * and only add noise to search. Drop text lines that appear on at least half the pages
 * (numbers are ignored when comparing, so "Page 3 of 8" matches "Page 4 of 8").
 */
function removeRepeatedLines(pages: Page[]): Page[] {
  if (pages.length < 3) return pages;
  const norm = (l: string) => l.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();

  const seenOn = new Map<string, number>();
  for (const p of pages) {
    const lines = new Set(p.blocks.flatMap((b) => (b.kind === "text" ? b.text.split("\n").map(norm) : [])));
    for (const l of lines) seenOn.set(l, (seenOn.get(l) ?? 0) + 1);
  }
  const limit = Math.max(3, pages.length / 2);
  const repeated = (l: string) => l.length < 100 && (seenOn.get(norm(l)) ?? 0) >= limit;

  return pages.map((p) => ({
    page: p.page,
    blocks: p.blocks
      .map((b) => (b.kind === "text" ? { ...b, text: b.text.split("\n").filter((l) => !repeated(l)).join("\n") } : b))
      .filter((b) => b.kind === "table" || b.text.trim()),
  }));
}

/** Group pieces into lines (top → bottom), and split each line into segments at big horizontal gaps. */
function buildLines(pieces: (Piece & { y: number; size: number })[]): Line[] {
  const byY = new Map<number, typeof pieces>();
  for (const p of pieces) {
    const key = [...byY.keys()].find((k) => Math.abs(k - p.y) <= SAME_LINE) ?? p.y;
    if (!byY.has(key)) byY.set(key, []);
    byY.get(key)!.push(p);
  }

  return [...byY.entries()]
    .sort((a, b) => b[0] - a[0]) // PDF y goes up, so sort top → bottom
    .map(([y, items]) => {
      items.sort((a, b) => a.x - b.x);
      const size = Math.max(...items.map((it) => it.size));
      const colGap = Math.max(8, size * 0.9); // a gap wider than ~1 character height = a new column
      const segments: Segment[] = [];
      for (const it of items) {
        const seg = segments[segments.length - 1];
        const gap = seg ? it.x - seg.end : Infinity;
        if (seg && gap <= colGap) {
          seg.text += (gap > 1 && !seg.text.endsWith(" ") && !it.str.startsWith(" ") ? " " : "") + it.str;
          seg.end = Math.max(seg.end, it.end);
        } else {
          segments.push({ x: it.x, end: it.end, text: it.str });
        }
      }
      segments.forEach((s) => (s.text = s.text.replace(/\s+/g, " ").trim()));
      return { y, size, segments };
    });
}

/** Walk the lines top → bottom and cut them into text blocks and table blocks. */
function toBlocks(lines: Line[]): Block[] {
  const blocks: Block[] = [];
  let text: string[] = [];
  const flushText = () => {
    if (text.length) blocks.push({ kind: "text", text: text.join("\n") });
    text = [];
  };

  let i = 0;
  while (i < lines.length) {
    const region = lines[i].segments.length >= 2 ? growRegion(lines, i) : null;
    const table = region ? buildTable(region) : null;

    if (table) {
      flushText();
      blocks.push(...table);
      i += region!.length;
    } else {
      text.push(lines[i].segments.map((s) => s.text).join(" | "));
      i++;
    }
  }
  flushText();
  return blocks;
}

/**
 * Starting at a multi-segment line, collect the lines that look like one table:
 * more multi-segment lines, plus single-segment lines that are wrapped cell text
 * (close below the previous line and lined up with a column).
 */
function growRegion(lines: Line[], start: number): Line[] {
  const region = [lines[start]];
  const starts = new Set(lines[start].segments.map((s) => Math.round(s.x)));
  const aligned = (x: number) => [...starts].some((s) => Math.abs(s - x) <= 4);
  let singles = 0; // single-segment lines in a row

  for (let j = start + 1; j < lines.length; j++) {
    const line = lines[j];
    const prev = region[region.length - 1];
    const gap = prev.y - line.y;
    if (gap > prev.size * 4.5) break; // a big vertical break ends the table (rows can be padded)

    if (line.segments.length >= 2) {
      line.segments.forEach((s) => starts.add(Math.round(s.x)));
      region.push(line);
      singles = 0;
      continue;
    }

    // A line with one piece of text belongs to the table if it lines up with a column and is either
    //  - tight under the previous line (wrapped cell text), or
    //  - NOT in the first column (a cell alone on its line, e.g. vertically centred).
    // After a loose gap, text in the first column is usually the paragraph after the table.
    const x = line.segments[0].x;
    const firstCol = Math.min(...starts);
    const isTight = gap < line.size * 1.6;
    if (aligned(x) && (isTight || x > firstCol + 8) && ++singles <= 6) region.push(line);
    else break;
  }

  // Single lines AFTER the last real row are only kept if they sit tight under it
  // (the last row's wrapped text). Otherwise they're the paragraph after the table.
  let lastMulti = region.length - 1;
  while (region[lastMulti].segments.length < 2) lastMulti--;
  let keep = lastMulti + 1;
  while (keep < region.length && region[keep - 1].y - region[keep].y < region[keep].size * 1.6) keep++;
  return region.slice(0, keep);
}

/**
 * Turn a region of lines into a table:
 *  1. find the columns: x-ranges covered by text, separated by empty vertical "gutters"
 *  2. put every segment into the column it lines up with (so empty cells stay empty)
 *  3. merge wrapped lines back into their row
 * Returns null if the region doesn't really look like a table.
 */
function buildTable(region: Line[]): Block[] | null {
  if (region.filter((l) => l.segments.length >= 2).length < 2) return null; // need 2+ real rows

  // 1. columns from horizontal coverage
  const segs = region.flatMap((l) => l.segments);
  const minX = Math.min(...segs.map((s) => s.x));
  const maxX = Math.max(...segs.map((s) => s.end));
  const width = maxX - minX;
  const covered = new Uint8Array(Math.ceil(width) + 1);
  for (const s of segs) {
    if (s.end - s.x > width * 0.6) continue; // a title spanning the whole table would hide the gutters
    for (let x = Math.floor(s.x - minX); x <= Math.ceil(s.end - minX); x++) covered[x] = 1;
  }
  // a column = a covered x-range; empty gaps narrower than 4 units don't count as gutters
  const cols: { x: number; end: number }[] = [];
  let x = 0;
  while (x < covered.length) {
    if (!covered[x]) { x++; continue; }
    const start = x;
    let end = x;
    while (x < covered.length) {
      if (covered[x]) { end = x++; continue; }
      let e = x;
      while (e < covered.length && !covered[e]) e++;
      if (e < covered.length && e - x < 4) { x = e; continue; } // tiny gap: same column
      break;
    }
    cols.push({ x: minX + start, end: minX + end });
    x = end + 1;
  }
  if (cols.length < 2) return null; // no consistent gutters: e.g. justified text with wide spaces

  const colOf = (s: Segment) => {
    const mid = (s.x + Math.min(s.end, s.x + 20)) / 2; // use the left part: robust for wide cells
    let best = 0;
    let bestDist = Infinity;
    cols.forEach((c, k) => {
      const d = mid < c.x ? c.x - mid : mid > c.end ? mid - c.end : 0;
      if (d < bestDist) { bestDist = d; best = k; }
    });
    return best;
  };

  // 2 + 3. rows
  // A wrapped line sits one normal line-height below the previous one (< ~1.6 × font size).
  // If the table's rows are spaced further apart than that ("padded"), the tight lines are
  // wrapped text. If rows are just as tight, only a line with an empty first cell is a wrap.
  const tight = (k: number) => region[k - 1].y - region[k].y < region[k].size * 1.6;
  const multi = region.map((l, k) => (l.segments.length >= 2 ? k : -1)).filter((k) => k > 0);
  const padded = multi.some((k) => !tight(k));

  const rows: string[][] = [];
  region.forEach((line, k) => {
    const cells: string[] = Array(cols.length).fill("");
    for (const s of line.segments) {
      const c = colOf(s);
      cells[c] = cells[c] ? `${cells[c]} ${s.text}` : s.text;
    }
    const prev = rows[rows.length - 1];
    const continuation = prev && k > 0 && tight(k) && (padded || cells[0] === "");
    if (continuation) {
      cells.forEach((t, c) => {
        if (!t) return;
        // "Dec 8–" + "14" → "Dec 8–14";  "Arrays, hashing," + "two pointers" → "…, two pointers"
        prev[c] = !prev[c] ? t : /[-–/]$/.test(prev[c]) ? prev[c] + t : `${prev[c]} ${t}`;
      });
    } else {
      rows.push(cells);
    }
  });

  // Bullets or numbers in a narrow first column ("●  text", "1.  text") = a list, not a table
  if (cols.length === 2 && rows.every((r) => /^([•●○◦▪■\-–*]|\(?\d{1,3}[.)]|\(?[a-z][.)])?$/i.test(r[0]))) {
    return [{ kind: "text", text: rows.map((r) => r.filter(Boolean).join(" ")).join("\n") }];
  }

  // Two columns of long prose = a two-column page layout, not a table → read left column, then right
  const avgLen = rows.flat().reduce((n, c) => n + c.length, 0) / (rows.length * cols.length);
  if (cols.length === 2 && avgLen > 40) {
    return [{ kind: "text", text: [...rows.map((r) => r[0]), ...rows.map((r) => r[1])].filter(Boolean).join("\n") }];
  }

  // Code with aligned comments ("a.push(x);    // O(1)") lines up like 2 columns, but isn't a table
  const comments = rows.filter((r) => /^(\/\/|#|--|\/\*)/.test(r[cols.length - 1])).length;
  if (cols.length === 2 && comments >= rows.length / 2) {
    return [{ kind: "text", text: rows.map((r) => r.filter(Boolean).join("  ")).join("\n") }];
  }

  const [header, ...body] = rows;
  return [{ kind: "table", header, rows: body }];
}

// ═════════════════════════════════════════════════════════════════════════════
// DOCX
// Convert to HTML (keeps tables as <table>), then split into text and table blocks.
// ═════════════════════════════════════════════════════════════════════════════

async function parseDocx(filePath: string): Promise<Page[]> {
  const { value: html } = await mammoth.convertToHtml({ path: filePath });
  const blocks: Block[] = [];
  let last = 0;

  for (const m of html.matchAll(/<table[\s\S]*?<\/table>/g)) {
    pushHtmlText(blocks, html.slice(last, m.index));
    const rows = [...m[0].matchAll(/<tr[\s\S]*?<\/tr>/g)].map((tr) =>
      [...tr[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((td) => htmlToText(td[1]).replace(/\n+/g, " ")),
    );
    if (rows.length >= 2) blocks.push({ kind: "table", header: rows[0], rows: rows.slice(1) });
    else if (rows.length === 1) pushHtmlText(blocks, rows[0].join(" | "));
    last = m.index + m[0].length;
  }
  pushHtmlText(blocks, html.slice(last));

  return [{ page: 1, blocks }]; // Word files have no fixed pages
}

function pushHtmlText(blocks: Block[], html: string) {
  const text = htmlToText(html);
  if (text) blocks.push({ kind: "text", text });
}

function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/g, "\n")
    .replace(/<\/(p|h[1-6]|li|tr)>/g, "\n")
    .replace(/<li>/g, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
}
