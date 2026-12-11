import { Router, type Response } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { prisma } from "../db/prisma.js";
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
        const user = await prisma.user.create({
            data: { email, passwordHash: hash },
            select: { id: true },
        });
        startSession(res, user.id);
        res.status(201).json({ id: user.id, email });
    } catch (err: any) {
        // P2002 = unique constraint violation (email already taken)
        if (err.code === "P2002") return res.status(409).json({ error: "Email already registered" });
        throw err;
    }
});

authRouter.post("/login", async (req, res) => {
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid email or password" });
    const { email, password } = parsed.data;

    const user = await prisma.user.findUnique({
        where: { email },
        select: { id: true, passwordHash: true },
    });
    // Same message for "no such user" and "wrong password", so nobody can probe which emails exist
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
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
    const user = await prisma.user.findUnique({
        where: { id: req.userId },
        select: { id: true, email: true },
    });
    res.json(user);
});