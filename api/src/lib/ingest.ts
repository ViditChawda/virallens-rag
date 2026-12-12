import { prisma } from "../db/prisma.js";
import { Prisma } from "../generated/prisma/client.js";
import { parseFile, pageText } from "./parse.js";
import { chunkPages } from "./chunk.js";
import { embedDocuments, toPgVector } from "./embed.js";
// An error message that's safe to show the user
class UserFacingError extends Error { }

const INSERT_BATCH = 200; // chunks per INSERT statement (9 params each, well under Postgres' limit)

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
    const totalText = pages.reduce((n, p) => n + pageText(p).trim().length, 0);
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

        // Insert in batches: one INSERT with many rows is far faster than one INSERT per chunk.
        // tsv is NOT inserted: it's GENERATED ALWAYS from content, so Postgres fills it in.
        // Raw SQL because Prisma can't write the vector column.
        for (let s = 0; s < chunks.length; s += INSERT_BATCH) {
          const rows = chunks.slice(s, s + INSERT_BATCH).map((c, k) => Prisma.sql`(
            ${v.id}::uuid, ${v.documentId}::uuid, ${v.userId}::uuid, ${s + k},
            ${c.pageStart}, ${c.pageEnd}, ${c.kind}::"ChunkKind", ${c.content},
            ${toPgVector(vectors[s + k])}::vector)`);
          await tx.$executeRaw`
            INSERT INTO chunks (version_id, document_id, user_id, chunk_index,
                                page_start, page_end, kind, content, embedding)
            VALUES ${Prisma.join(rows)}`;
        }

        // If a NEWER version is already current (e.g. v3 finished before v2), don't take over:
        // just mark this one ready and leave the newer one answering.
        const newerIsCurrent = await tx.documentVersion.findFirst({
          where: { documentId: v.documentId, isCurrent: true, versionNo: { gt: v.versionNo } },
          select: { id: true },
        });

        if (!newerIsCurrent) {
          // this version becomes the current one: old current → false, this → true
          await tx.documentVersion.updateMany({
            where: { documentId: v.documentId, isCurrent: true },
            data: { isCurrent: false },
          });
        }
        await tx.documentVersion.update({
          where: { id: v.id },
          data: { status: "ready", isCurrent: !newerIsCurrent, pages: pages.length },
        });
      },
      { timeout: 120_000 }, // the default is 5s; big files need longer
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