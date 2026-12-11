import "dotenv/config";
import express, { type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { prisma } from "./db/prisma.js";

import { authRouter } from "./routes/auth.js";
import { documentsRouter } from "./routes/document.js";
import { resumePendingIngests } from "./lib/ingest.js";
import { chatRouter } from "./routes/chat.js";

const app = express();
app.use(cors({ origin: process.env.WEB_ORIGIN, credentials: true }));
app.use(express.json());
app.use(cookieParser());

app.get("/health", async (_req, res) => {
  await prisma.$queryRaw`SELECT 1`;
  res.json({ ok: true });
});

app.use("/auth", authRouter);
app.use("/documents", documentsRouter); // must be AFTER authRouter, because it uses requireUser")
app.use("/conversations", chatRouter);
// Error handler: must be AFTER all routes
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(500).json({ error: "Something went wrong" });
});


const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => {
  console.log(`api on :${port}`);
  resumePendingIngests().catch(console.error); // pick up uploads left queued/processing
});