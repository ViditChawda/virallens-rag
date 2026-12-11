import { Router } from "express";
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

// Upload a new document
documentsRouter.post("/", (req, res, next) => {
  upload.single("file")(req, res, async (err) => {
    // multer errors (too big, wrong type) → 400 with a clear message
    if (err) {
      const msg = err.code === "LIMIT_FILE_SIZE" ? "File is larger than 20 MB" : err.message;
      return res.status(400).json({ error: msg });
    }
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });

    try {
      const userId = req.userId!;
      // document + first version in ONE transaction: both are created, or neither is
      const result = await prisma.$transaction(async (tx) => {
        const doc = await tx.document.create({
          data: { userId, name: req.file!.originalname },
        });
        const version = await tx.documentVersion.create({
          data: {
            documentId: doc.id,
            userId,
            versionNo: 1,
            filePath: req.file!.path,
            mime: req.file!.mimetype,
            sizeBytes: req.file!.size,
            status: "queued",
          },
        });
        return { doc, version };
      });

      // TODO step 2: start ingestion for result.version.id here
      ingestVersion(result.version.id).catch(console.error);
      
      res.status(201).json({
        id: result.doc.id,
        name: result.doc.name,
        status: result.version.status,
        versionNo: 1,
      });
    } catch (e) {
      fs.rmSync(req.file.path, { force: true }); // DB failed → don't leave an orphan file
      next(e);
    }
  });
});

// List my documents with their latest version's status
documentsRouter.get("/", async (req, res) => {
  const docs = await prisma.document.findMany({
    where: { userId: req.userId! },          // only MY documents
    orderBy: { createdAt: "desc" },
    include: {
      versions: { orderBy: { versionNo: "desc" }, take: 1 }, // latest version only
    },
  });

  res.json(
    docs.map((d) => ({
      id: d.id,
      name: d.name,
      createdAt: d.createdAt,
      versionNo: d.versions[0]?.versionNo,
      status: d.versions[0]?.status,
      error: d.versions[0]?.error,
      pages: d.versions[0]?.pages,
    })),
  );
});