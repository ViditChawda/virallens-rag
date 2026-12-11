import { readFile } from "node:fs/promises";
import path from "node:path";
import mammoth from "mammoth";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

export type Page = { page: number; text: string };

export async function parseFile(filePath: string): Promise<Page[]> {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".pdf") return parsePdf(filePath);
  if (ext === ".docx") {
    const { value } = await mammoth.extractRawText({ path: filePath });
    return [{ page: 1, text: value }];
  }
  // .txt / .md
  return [{ page: 1, text: await readFile(filePath, "utf8") }];
}

type Item = { x: number; width: number; str: string };

async function parsePdf(filePath: string): Promise<Page[]> {
  const data = new Uint8Array(await readFile(filePath));
  const pdf = await getDocument({ data, useSystemFonts: true }).promise;
  const pages: Page[] = [];

  for (let i = 1; i <= pdf.numPages; i++) {
    const content = await (await pdf.getPage(i)).getTextContent();

    // 1. group text pieces into lines by their vertical position (y)
    const lines = new Map<number, Item[]>();
    for (const item of content.items) {
      if (!("str" in item) || !item.str.trim()) continue;
      const y = Math.round(item.transform[5]);
      const key = [...lines.keys()].find((k) => Math.abs(k - y) <= 2) ?? y; // same line if within 2 units
      if (!lines.has(key)) lines.set(key, []);
      lines.get(key)!.push({ x: item.transform[4], width: item.width, str: item.str });
    }

    // 2. build each line left→right; a big horizontal gap = a new table column → " | "
    const text = [...lines.entries()]
      .sort((a, b) => b[0] - a[0]) // PDF y goes up, so sort top → bottom
      .map(([, items]) => {
        items.sort((a, b) => a.x - b.x);
        let line = "";
        let lastEnd = -Infinity;
        for (const it of items) {
          const gap = it.x - lastEnd;
          if (line === "") line = it.str;
          else if (gap > 15) line += " | " + it.str;   // column break
          else line += (gap > 1 ? " " : "") + it.str;  // same phrase
          lastEnd = it.x + it.width;
        }
        return line;
      })
      .join("\n");

    pages.push({ page: i, text });
  }
  return pages;
}