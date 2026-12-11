import "dotenv/config";
import express, { type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { pool } from "./db/pool.js";
import { migrate } from "./db/migrate.js";
import { authRouter } from "./routes/auth.js";

const app = express();
app.use(cors({ origin: process.env.WEB_ORIGIN, credentials: true }));
app.use(express.json());
app.use(cookieParser());

app.get("/health", async (_req, res) => {
  await pool.query("SELECT 1");
  res.json({ ok: true });
});

app.use("/auth", authRouter);

// Error handler: must be AFTER all routes
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(500).json({ error: "Something went wrong" });
});

await migrate(pool);   // create tables before accepting requests
const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => console.log(`api on :${port}`));