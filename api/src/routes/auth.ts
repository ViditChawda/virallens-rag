import { Router, type Response } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { pool } from "../db/pool.js";
import { requireUser, SESSION_COOKIE } from "../middleware/requireUser.js";

export const authRouter = Router();

const credentials = z.object({
    email: z.string().trim().toLowerCase().email(),
    password: z.string().min(8, "Password must be at least 8 characters"),
});

function startSession(res: Response, userId: string) {
    const token = jwt.sign({ sub: userId }, process.env.JWT_SECRET!, { expiresIn: "7d" });
    res.cookie(SESSION_COOKIE, token, {
        httpOnly: true,       // JavaScript in the page can't read it (XSS-safe)
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        maxAge: 7 * 24 * 60 * 60 * 1000,
    });
}

authRouter.post("/signup", async (req, res) => {
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });
    const { email, password } = parsed.data;

    try {
        const hash = await bcrypt.hash(password, 10);
        const { rows } = await pool.query(
            "INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id",
            [email, hash],
        );
        startSession(res, rows[0].id);
        res.status(201).json({ id: rows[0].id, email });
    } catch (err: any) {
        if (err.code === "23505") return res.status(409).json({ error: "Email already registered" });
        throw err;
    }
});

authRouter.post("/login", async (req, res) => {
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid email or password" });
    const { email, password } = parsed.data;

    const { rows } = await pool.query("SELECT id, password_hash FROM users WHERE email = $1", [email]);
    const user = rows[0];
    // Same message for "no such user" and "wrong password", so nobody can probe which emails exist
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
        return res.status(401).json({ error: "Invalid email or password" });
    }
    startSession(res, user.id);
    res.json({ id: user.id, email });
});

authRouter.post("/logout", (_req, res) => {
    res.clearCookie(SESSION_COOKIE);
    res.status(204).end();
});

authRouter.get("/me", requireUser, async (req, res) => {
    const { rows } = await pool.query("SELECT id, email FROM users WHERE id = $1", [req.userId]);
    res.json(rows[0]);
});