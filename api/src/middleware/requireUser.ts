import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";

export const SESSION_COOKIE = "session";

// Teach TypeScript that req.userId exists
declare global {
  namespace Express {
    interface Request { userId?: string }
  }
}

export function requireUser(req: Request, res: Response, next: NextFunction) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return res.status(401).json({ error: "Not signed in" });
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET!) as { sub: string };
    req.userId = payload.sub;   // the ONLY source of the user id
    next();
  } catch {
    res.status(401).json({ error: "Session expired" });
  }
}