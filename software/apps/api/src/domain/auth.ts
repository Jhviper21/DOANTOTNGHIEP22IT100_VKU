import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import { config } from "../config.js";

const scrypt = promisify(scryptCallback);
const TOKEN_TTL_SECONDS = 60 * 60 * 12;

export const loginSchema = z.object({
  email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
  password: z.string().min(8).max(128),
});

export const createUserSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
  password: z.string().min(10).max(128),
  role: z.enum(["ADMIN", "CAREGIVER"]).default("CAREGIVER"),
});

// Public self-registration is caregiver-only; reject a client-supplied role.
export const registerSchema = createUserSchema.omit({ role: true }).strict();

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: "ADMIN" | "CAREGIVER";
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, 64) as Buffer;
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [algorithm, saltHex, hashHex] = stored.split("$");
  if (algorithm !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = await scrypt(password, Buffer.from(saltHex, "hex"), expected.length) as Buffer;
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function base64url(value: string | Buffer) {
  return Buffer.from(value).toString("base64url");
}

function signature(input: string) {
  return createHmac("sha256", config.jwtSecret).update(input).digest("base64url");
}

export function createAccessToken(user: SessionUser) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({ ...user, iat: now, exp: now + TOKEN_TTL_SECONDS }));
  const content = `${header}.${payload}`;
  return `${content}.${signature(content)}`;
}

export function verifyAccessToken(token: string): SessionUser | null {
  try {
    const [header, payload, suppliedSignature] = token.split(".");
    if (!header || !payload || !suppliedSignature) return null;
    const content = `${header}.${payload}`;
    const expected = Buffer.from(signature(content));
    const supplied = Buffer.from(suppliedSignature);
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as SessionUser & { exp?: number };
    if (!claims.id || !claims.email || !claims.name || !["ADMIN", "CAREGIVER"].includes(claims.role)) return null;
    if (!claims.exp || claims.exp <= Math.floor(Date.now() / 1000)) return null;
    return { id: claims.id, name: claims.name, email: claims.email, role: claims.role };
  } catch {
    return null;
  }
}
