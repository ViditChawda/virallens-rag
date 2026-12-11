// pgvector helpers. Prisma has no native vector type, so the `embedding`
// column is Unsupported("vector(1536)") and is read/written with raw SQL.
import { prisma } from "./prisma.js";

export const EMBEDDING_DIMS = 1536;

/** Format a JS number array as a pgvector literal: '[0.1,0.2,...]' */
export function toVectorLiteral(embedding: number[]): string {
  if (embedding.length !== EMBEDDING_DIMS) {
    throw new Error(`Expected ${EMBEDDING_DIMS} dims, got ${embedding.length}`);
  }
  return `[${embedding.join(",")}]`;
}

/** Store the embedding for an existing chunk. */
export async function setChunkEmbedding(chunkId: string, embedding: number[]) {
  await prisma.$executeRaw`
    UPDATE chunks
    SET embedding = ${toVectorLiteral(embedding)}::vector
    WHERE id = ${chunkId}::uuid`;
}

export type ChunkMatch = {
  id: string;
  document_id: string;
  version_id: string;
  page_start: number;
  page_end: number;
  content: string;
  similarity: number;
};

/**
 * Top-k chunks for a user by cosine similarity (uses the HNSW index).
 * Only searches current document versions.
 */
export async function searchChunks(userId: string, queryEmbedding: number[], k = 8) {
  const vec = toVectorLiteral(queryEmbedding);
  return prisma.$queryRaw<ChunkMatch[]>`
    SELECT c.id, c.document_id, c.version_id, c.page_start, c.page_end, c.content,
           1 - (c.embedding <=> ${vec}::vector) AS similarity
    FROM chunks c
    JOIN document_versions v ON v.id = c.version_id AND v.is_current
    WHERE c.user_id = ${userId}::uuid AND c.embedding IS NOT NULL
    ORDER BY c.embedding <=> ${vec}::vector
    LIMIT ${k}`;
}
