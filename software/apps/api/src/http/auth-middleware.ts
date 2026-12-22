import type { NextFunction, Request, Response } from "express";
import { verifyAccessToken, type SessionUser } from "../domain/auth.js";
import { pool } from "../db/pool.js";
import { config } from "../config.js";

declare global {
  namespace Express {
    interface Request {
      user?: SessionUser;
    }
  }
}

export async function requireAuth(request: Request, response: Response, next: NextFunction) {
  const authorization = request.header("authorization");
  const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
  const claims = token ? verifyAccessToken(token) : null;
  if (!claims) return response.status(401).json({ error: "Please sign in to continue" });
  const result = await pool.query<{ id: string; name: string; email: string; role: "ADMIN" | "CAREGIVER" }>(
    "SELECT id,name,email,role FROM users WHERE id=$1 AND active=TRUE", [claims.id],
  );
  if (!result.rows[0]) return response.status(401).json({ error: "This account is disabled or no longer exists" });
  request.user = result.rows[0];
  next();
}

export function requireAdmin(request: Request, response: Response, next: NextFunction) {
  if (request.user?.role !== "ADMIN") return response.status(403).json({ error: "This feature is available to administrators only" });
  next();
}

export function requireDeviceKey(request: Request, response: Response, next: NextFunction) {
  if (request.header("x-device-key") !== config.deviceApiKey) return response.status(401).json({ error: "Device authentication failed" });
  next();
}
