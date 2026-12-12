// Show how a file will be parsed and chunked, without uploading it.
// Usage: npm run inspect -- path/to/file.pdf [--full]
import { parseFile } from "../src/lib/parse.js";
import { chunkPages } from "../src/lib/chunk.js";

const file = process.argv[2];
const full = process.argv.includes("--full");
if (!file) {
  console.error("Usage: npm run inspect -- path/to/file.pdf [--full]");
  process.exit(1);
}

const pages = await parseFile(file);
const tables = pages.flatMap((p) => p.blocks).filter((b) => b.kind === "table").length;
const chunks = chunkPages(pages);

console.log(`${file}\n${pages.length} page(s) · ${tables} table(s) · ${chunks.length} chunk(s)\n`);
for (const [i, c] of chunks.entries()) {
  const pagesLabel = c.pageStart === c.pageEnd ? `p.${c.pageStart}` : `p.${c.pageStart}-${c.pageEnd}`;
  console.log(`── chunk ${i} · ${c.kind} · ${pagesLabel} · ${c.content.length} chars ──`);
  console.log(full || c.content.length <= 700 ? c.content : c.content.slice(0, 700) + "\n…(use --full to see everything)");
  console.log();
}
