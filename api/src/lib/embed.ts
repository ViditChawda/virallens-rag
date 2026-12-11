import { pipeline } from "@huggingface/transformers";

const MODEL = "Xenova/bge-small-en-v1.5"; // 384 dimensions, runs locally
const BATCH = 16;

// Load the model once and reuse it (loading takes a few seconds)
let extractor: Promise<any> | null = null;
function getExtractor() {
  extractor ??= pipeline("feature-extraction", MODEL, { dtype: "q8" }); // q8 = smaller, faster
  return extractor;
}

// Embed many texts (chunks), in batches
export async function embedDocuments(texts: string[]): Promise<number[][]> {
  const model = await getExtractor();
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const output = await model(texts.slice(i, i + BATCH), { pooling: "cls", normalize: true });
    vectors.push(...(output.tolist() as number[][]));
  }
  return vectors;
}

// bge models expect this instruction in front of search QUESTIONS (not in front of chunks)
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";
export async function embedQuery(question: string): Promise<number[]> {
  const [vector] = await embedDocuments([QUERY_PREFIX + question]);
  return vector;
}

// pgvector wants the text form "[0.1,0.2,...]"
export const toPgVector = (v: number[]) => `[${v.join(",")}]`;