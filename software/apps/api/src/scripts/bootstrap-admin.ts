import "../config.js";
import { pool } from "../db/pool.js";
import { hashPassword } from "../domain/auth.js";

async function main() {
  const name = process.env.ADMIN_NAME?.trim();
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!name || !email || !password || password.length < 10) {
    throw new Error("Set ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD (at least 10 characters) in software/.env");
  }
  const passwordHash = await hashPassword(password);
  const result = await pool.query(
    `INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,'ADMIN')
     ON CONFLICT(email) DO NOTHING RETURNING id`, [name, email, passwordHash],
  );
  if (result.rowCount === 0) {
    console.info(`Admin account already exists for ${email}; the existing password was not changed.`);
  } else {
    console.info(`Admin account created for ${email}; use the configured ADMIN_PASSWORD to sign in.`);
  }
}

main().catch((error: unknown) => { console.error("Admin bootstrap failed:", error); process.exitCode = 1; })
  .finally(async () => { await pool.end(); });
