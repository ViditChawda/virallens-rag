import { Router, type Request, type Response } from "express";
import multer from "multer";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { prisma } from "../db/prisma.js";
import { requireUser } from "../middleware/requireUser.js";
import { ingestVersion } from "../lib/ingest.js";

export const documentsRouter = Router();
documentsRouter.use(requireUser); // every route below needs a logged-in user

const UPLOAD_DIR = process.env.UPLOAD_DIR ?? "./uploads";
const ALLOWED = [".pdf", ".docx", ".txt", ".md"];
const MAX_BYTES = 20 * 1024 * 1024; // 20 MB

const upload = multer({
  storage: multer.diskStorage({
    // each user gets their own folder: uploads/<userId>/
    destination: (req, _file, cb) => {
      const dir = path.join(UPLOAD_DIR, req.userId!);
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    // random file name on disk; never trust the user's file name for paths
    filename: (_req, file, cb) => {
      cb(null, randomUUID() + path.extname(file.originalname).toLowerCase());
    },
  }),
  limits: { fileSize: MAX_BYTES },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ALLOWED.includes(ext)) cb(null, true);
    else cb(new Error(`Unsupported file type. Allowed: ${ALLOWED.join(", ")}`));
  },
});

// Run multer and return the file, or send a 400 and return null
function receiveFile(req: Request, res: Response): Promise<Express.Multer.File | null> {
  return new Promise((resolve) => {
    upload.single("file")(req, res, (err) => {
      if (err) {
        const msg = err.code === "LIMIT_FILE_SIZE" ? "File is larger than 20 MB" : err.message;
        res.status(400).json({ error: msg });
        return resolve(null);
      }
      if (!req.file) {
        res.status(400).json({ error: "No file uploaded" });
        return resolve(null);
      }
      resolve(req.file);
    });
  });
}

// ─────────────────────────────────────────────
// Upload a new document (creates version 1)
// ─────────────────────────────────────────────
documentsRouter.post("/", async (req, res, next) => {
  const file = await receiveFile(req, res);
  if (!file) return;

  try {
    const userId = req.userId!;
    // document + first version in ONE transaction: both are created, or neither is
    const result = await prisma.$transaction(async (tx) => {
      const doc = await tx.document.create({
        data: { userId, name: file.originalname },
      });
      const version = await tx.documentVersion.create({
        data: {
          documentId: doc.id,
          userId,
          versionNo: 1,
          filePath: file.path,
          mime: file.mimetype,
          sizeBytes: file.size,
          status: "queued",
        },
      });
      return { doc, version };
    });

    // process in the background; the user doesn't wait
    ingestVersion(result.version.id).catch(console.error);

    res.status(201).json({
      id: result.doc.id,
      name: result.doc.name,
      status: result.version.status,
      versionNo: 1,
    });
  } catch (e) {
    fs.rmSync(file.path, { force: true }); // DB failed → don't leave an orphan file
    next(e);
  }
});

// ─────────────────────────────────────────────
// List my documents: latest version + which version is answering
// ─────────────────────────────────────────────
documentsRouter.get("/", async (req, res) => {
  const docs = await prisma.document.findMany({
    where: { userId: req.userId! }, // only MY documents
    orderBy: { createdAt: "desc" },
    include: { versions: { orderBy: { versionNo: "desc" } } },
  });

  res.json(
    docs.map((d) => {
      const latest = d.versions[0];
      const current = d.versions.find((v) => v.isCurrent);
      return {
        id: d.id,
        name: d.name,
        createdAt: d.createdAt,
        versionNo: latest?.versionNo,
        status: latest?.status,
        error: latest?.error,
        pages: (current ?? latest)?.pages,
        currentVersionNo: current?.versionNo ?? null, // the version answering questions
      };
    }),
  );
});

// ─────────────────────────────────────────────
// Upload a NEW VERSION of an existing document
// ─────────────────────────────────────────────
documentsRouter.post("/:id/versions", async (req, res, next) => {
  const userId = req.userId!;
  // check ownership BEFORE accepting the file
  const doc = await prisma.document.findFirst({ where: { id: req.params.id, userId } });
  if (!doc) return res.status(404).json({ error: "Document not found" });

  const file = await receiveFile(req, res);
  if (!file) return;

  try {
    const version = await prisma.$transaction(async (tx) => {
      const last = await tx.documentVersion.findFirst({
        where: { documentId: doc.id },
        orderBy: { versionNo: "desc" },
      });
      return tx.documentVersion.create({
        data: {
          documentId: doc.id,
          userId,
          versionNo: (last?.versionNo ?? 0) + 1,
          filePath: file.path,
          mime: file.mimetype,
          sizeBytes: file.size,
          status: "queued",
          // isCurrent stays false: ingestion flips it ONLY when this version is ready
        },
      });
    });

    await prisma.document.update({ where: { id: doc.id }, data: { name: file.originalname } });
    ingestVersion(version.id).catch(console.error);

    res.status(201).json({ id: doc.id, versionNo: version.versionNo, status: version.status });
  } catch (e) {
    fs.rmSync(file.path, { force: true });
    next(e);
  }
});

// ─────────────────────────────────────────────
// The original file of ONE version, so a citation can open the exact
// file (and page) the answer came from.
// ─────────────────────────────────────────────
const MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
};

documentsRouter.get("/:id/versions/:versionNo/file", async (req, res) => {
  const versionNo = Number(req.params.versionNo);
  if (!Number.isInteger(versionNo) || versionNo < 1) return res.status(404).json({ error: "File not found" });

  // owner check is part of the query: someone else's document looks exactly like a missing one
  const version = await prisma.documentVersion.findFirst({
    where: { documentId: req.params.id, versionNo, userId: req.userId! },
    include: { document: { select: { name: true } } },
  });
  // the path comes from the database, never from the URL
  if (!version || !fs.existsSync(version.filePath)) return res.status(404).json({ error: "File not found" });

  const ext = path.extname(version.filePath).toLowerCase();
  res.setHeader("Content-Type", MIME[ext] ?? "application/octet-stream");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  // PDFs open in the browser; other types download. Name is encoded, so it can't break the header.
  const disposition = ext === ".pdf" ? "inline" : "attachment";
  res.setHeader("Content-Disposition", `${disposition}; filename*=UTF-8''${encodeURIComponent(version.document.name)}`);
  res.sendFile(path.resolve(version.filePath));
});

// ─────────────────────────────────────────────
// Retry processing of a document's latest version
// ─────────────────────────────────────────────
documentsRouter.post("/:id/retry", async (req, res) => {
  const version = await prisma.documentVersion.findFirst({
    where: { documentId: req.params.id, userId: req.userId! }, // only MY documents
    orderBy: { versionNo: "desc" },
  });
  if (!version) return res.status(404).json({ error: "Document not found" });

  ingestVersion(version.id).catch(console.error);
  res.json({ status: "queued" });
});

// ─────────────────────────────────────────────
// Delete a document: file, versions, chunks, and answers that cited it
// ─────────────────────────────────────────────
documentsRouter.delete("/:id", async (req, res) => {
  const userId = req.userId!;
  const doc = await prisma.document.findFirst({
    where: { id: req.params.id, userId },
    include: { versions: { select: { filePath: true } } },
  });
  if (!doc) return res.status(404).json({ error: "Document not found" });

  await prisma.$transaction(async (tx) => {
    // 1) answers that cited this document contain text taken from it → remove that text too
    await tx.$executeRaw`
      UPDATE messages
      SET content = '[Answer removed because a source document was deleted]', citations = '[]'::jsonb
      WHERE user_id = ${userId}::uuid
        AND citations @> ${JSON.stringify([{ documentId: doc.id }])}::jsonb`;

    // 2) delete the document → versions and chunks (text + vectors) go with it via CASCADE
    await tx.document.delete({ where: { id: doc.id } });
  });

  // 3) remove the original files from disk (after the DB commit succeeds)
  for (const v of doc.versions) fs.rmSync(v.filePath, { force: true });

  res.status(204).end();
});