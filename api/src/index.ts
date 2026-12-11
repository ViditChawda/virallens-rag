import "dotenv/config";          // loads .env into process.env
import express from "express";
import pg from "pg";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

const app = express();
app.use(express.json());         // parse JSON request bodies

app.get("/health", async (_req, res) => {
  await pool.query("SELECT 1");  // proves the DB connection works
  res.json({ ok: true });
});

const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => console.log(`api on :${port}`));