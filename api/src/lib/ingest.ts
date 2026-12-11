import { prisma } from "../db/prisma.js";
import { parseFile } from "./parse.js";
import { chunkPages } from "./chunk.js";
import { embedDocuments, toPgVector } from "./embed.js";
// An error message that's safe to show the user
class UserFacingError extends Error { }

/**
 * On server start: re-run versions that never finished (server restarted
 * mid-ingest, or uploaded before ingestion existed). One at a time.
 */
export async function resumePendingIngests() {
  const pending = await prisma.documentVersion.findMany({
    where: { status: { in: ["queued", "processing"] } },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  if (pending.length) console.log(`resuming ${pending.length} unfinished ingest(s)`);
  for (const { id } of pending) await ingestVersion(id);
}

export async function ingestVersion(versionId: string) {
  const v = await prisma.documentVersion.update({
    where: { id: versionId },
    data: { status: "processing", error: null },
  });

  try {
    const pages = await parseFile(v.filePath);
    const totalText = pages.reduce((n, p) => n + p.text.trim().length, 0);
    if (totalText < 20) {
      throw new UserFacingError("No readable text found. It may be a scanned PDF (OCR isn't supported).");
    }

    const chunks = chunkPages(pages);
    console.log(`ingest ${versionId}: ${pages.length} pages → ${chunks.length} chunks`);

    // Put the document name in front of each chunk before embedding,
    // so a chunk like "Rent is due on the 1st" still "knows" it's from the rental agreement
    const doc = await prisma.document.findUniqueOrThrow({ where: { id: v.documentId } });
    const vectors = await embedDocuments(chunks.map((c) => `${doc.name}\n${c.content}`));
    console.log(`ingest ${versionId}: embedded ${vectors.length} chunks`);

    await prisma.$transaction(
      async (tx) => {
        await tx.chunk.deleteMany({ where: { versionId } }); // makes "retry" safe

        for (const [i, c] of chunks.entries()) {
          // tsv is NOT inserted: it's GENERATED ALWAYS from content, so Postgres fills it in.
          // (raw SQL is still needed once we add the embedding vector column)
          await tx.$executeRaw`
  INSERT INTO chunks (version_id, document_id, user_id, chunk_index,
                      page_start, page_end, kind, content, embedding)
  VALUES (${v.id}::uuid, ${v.documentId}::uuid, ${v.userId}::uuid, ${i},
          ${c.pageStart}, ${c.pageEnd}, ${c.kind}::"ChunkKind", ${c.content},
          ${toPgVector(vectors[i])}::vector)`;
        }

        // this version becomes the current one: old current → false, this → true
        await tx.documentVersion.updateMany({
          where: { documentId: v.documentId, isCurrent: true },
          data: { isCurrent: false },
        });
        await tx.documentVersion.update({
          where: { id: v.id },
          data: { status: "ready", isCurrent: true, pages: pages.length },
        });
      },
      { timeout: 60_000 }, // the default is 5s; big PDFs need longer
    );
  } catch (err) {
    console.error(`ingest ${versionId} failed:`, err);
    await prisma.documentVersion.update({
      where: { id: versionId },
      data: {
        status: "failed",
        error: err instanceof UserFacingError ? err.message : "Could not process this file",
      },
    });
  }
}