import { spawnSync } from "node:child_process";
import { createConnection } from "node:net";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const softwareRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const configPath = path.join(softwareRoot, ".env");
const stateRoot = path.join(softwareRoot, ".local", "native-infra");
const command = process.argv[2] ?? "status";

function run(binary, args, options = {}) {
  const result = spawnSync(binary, args, { cwd: softwareRoot, encoding: "utf8", ...options });
  if (result.error) throw new Error(`${binary} is unavailable: ${result.error.message}`);
  if (result.status !== 0) {
    const details = (result.stderr || result.stdout || "").trim();
    throw new Error(`${binary} failed${details ? `: ${details}` : ""}`);
  }
  return (result.stdout ?? "").trim();
}

function parseConfig() {
  if (!fs.existsSync(configPath)) throw new Error("Missing software/.env; copy .env.example and set local credentials first.");
  const env = dotenv.parse(fs.readFileSync(configPath));
  const required = ["POSTGRES_USER", "POSTGRES_DB", "POSTGRES_PASSWORD", "MQTT_USERNAME", "MQTT_PASSWORD"];
  const missing = required.filter((key) => !env[key]);
  if (missing.length) throw new Error(`Missing required .env values: ${missing.join(", ")}`);
  if (!/^[A-Za-z0-9_]+$/.test(env.POSTGRES_USER) || !/^[A-Za-z0-9_]+$/.test(env.POSTGRES_DB)) {
    throw new Error("POSTGRES_USER and POSTGRES_DB must contain only letters, numbers and underscores.");
  }
  if (!/^[A-Za-z0-9_-]+$/.test(env.MQTT_USERNAME)) throw new Error("MQTT_USERNAME must contain only letters, numbers, _ or -.");
  const port = Number(env.POSTGRES_PORT || 5432);
  const mqttPort = Number(env.MQTT_PORT || 1883);
  if (!Number.isInteger(port) || port < 1 || port > 65_535 || !Number.isInteger(mqttPort) || mqttPort < 1 || mqttPort > 65_535) {
    throw new Error("POSTGRES_PORT and MQTT_PORT must be valid TCP ports.");
  }
  const bindAddress = env.MQTT_BIND_ADDRESS || "127.0.0.1";
  if (bindAddress !== "0.0.0.0" && bindAddress !== "127.0.0.1" && !/^\d{1,3}(\.\d{1,3}){3}$/.test(bindAddress)) {
    throw new Error("MQTT_BIND_ADDRESS must be an IPv4 address.");
  }
  return { ...env, POSTGRES_PORT: port, MQTT_PORT: mqttPort, MQTT_BIND_ADDRESS: bindAddress };
}

function portIsAvailable(port, host = "127.0.0.1") {
  return new Promise((resolve, reject) => {
    const server = createConnection({ host, port });
    server.setTimeout(500);
    server.once("connect", () => { server.destroy(); resolve(false); });
    server.once("timeout", () => { server.destroy(); resolve(true); });
    server.once("error", () => resolve(true));
  });
}

async function waitForPort(port, host = "127.0.0.1") {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (!(await portIsAvailable(port, host))) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Service did not start listening on ${host}:${port}. Check logs under software/.local/native-infra.`);
}

const postgresDir = path.join(stateRoot, "postgres");
const postgresLog = path.join(stateRoot, "postgres.log");
const mosquittoDir = path.join(stateRoot, "mosquitto");
const mosquittoConfig = path.join(mosquittoDir, "mosquitto.conf");
const mosquittoPassword = path.join(mosquittoDir, "password_file");
const mosquittoPid = path.join(mosquittoDir, "mosquitto.pid");
const mosquittoLog = path.join(mosquittoDir, "mosquitto.log");

function ensureStateDirs() {
  fs.mkdirSync(postgresDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(mosquittoDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(stateRoot, 0o700);
  fs.chmodSync(mosquittoDir, 0o700);
}

function postgresIsRunning() {
  const result = spawnSync("pg_ctl", ["status", "-D", postgresDir], { encoding: "utf8" });
  return result.status === 0;
}

async function startPostgres(env) {
  if (postgresIsRunning()) {
    await waitForPort(env.POSTGRES_PORT);
    return;
  }
  if (fs.existsSync(path.join(postgresDir, "PG_VERSION"))) {
    if (!(await portIsAvailable(env.POSTGRES_PORT))) throw new Error(`PostgreSQL port ${env.POSTGRES_PORT} is occupied by another process.`);
  } else {
    if (fs.readdirSync(postgresDir).length) throw new Error(`PostgreSQL data directory is not empty but has no PG_VERSION: ${postgresDir}`);
    const pwFile = path.join(stateRoot, "postgres-init-password");
    fs.writeFileSync(pwFile, `${env.POSTGRES_PASSWORD}\n`, { mode: 0o600 });
    try {
      run("initdb", ["-D", postgresDir, "-U", env.POSTGRES_USER, "--pwfile", pwFile,
        "--auth-local=scram-sha-256", "--auth-host=scram-sha-256", "--encoding=UTF8"]);
    } finally {
      fs.rmSync(pwFile, { force: true });
    }
  }
  run("pg_ctl", ["-D", postgresDir, "-l", postgresLog, "-o", `-h 127.0.0.1 -p ${env.POSTGRES_PORT}`, "-w", "start"]);
  await waitForPort(env.POSTGRES_PORT);
  const authEnv = { ...process.env, PGPASSWORD: env.POSTGRES_PASSWORD };
  const exists = run("psql", ["-h", "127.0.0.1", "-p", String(env.POSTGRES_PORT), "-U", env.POSTGRES_USER,
    "-d", "postgres", "-Atqc", `SELECT 1 FROM pg_database WHERE datname='${env.POSTGRES_DB}'`], { env: authEnv });
  if (exists !== "1") run("createdb", ["-h", "127.0.0.1", "-p", String(env.POSTGRES_PORT), "-U", env.POSTGRES_USER, env.POSTGRES_DB], { env: authEnv });
}

function mosquittoIsRunning() {
  if (!fs.existsSync(mosquittoPid)) return false;
  const pid = Number(fs.readFileSync(mosquittoPid, "utf8").trim());
  if (!Number.isInteger(pid) || pid < 1) return false;
  const result = spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
  return result.status === 0 && result.stdout.includes(mosquittoConfig);
}

function writeMosquittoPassword(env) {
  const createFile = !fs.existsSync(mosquittoPassword);
  const args = [...(createFile ? ["-c"] : []), mosquittoPassword, env.MQTT_USERNAME];
  const result = spawnSync("mosquitto_passwd", args, {
    input: `${env.MQTT_PASSWORD}\n${env.MQTT_PASSWORD}\n`, encoding: "utf8",
  });
  if (result.error || result.status !== 0) throw new Error("Could not create the local Mosquitto password file.");
  fs.chmodSync(mosquittoPassword, 0o600);
}

async function startMosquitto(env) {
  const config = [
    `listener ${env.MQTT_PORT} ${env.MQTT_BIND_ADDRESS}`,
    "allow_anonymous false",
    `password_file ${mosquittoPassword}`,
    "persistence true",
    `persistence_location ${mosquittoDir}/`,
    `pid_file ${mosquittoPid}`,
    `log_dest file ${mosquittoLog}`,
    "",
  ].join("\n");
  fs.writeFileSync(mosquittoConfig, config, { mode: 0o600 });
  if (mosquittoIsRunning()) return;
  if (!(await portIsAvailable(env.MQTT_PORT))) throw new Error(`MQTT port ${env.MQTT_PORT} is occupied by another process.`);
  writeMosquittoPassword(env);
  run("mosquitto", ["-c", mosquittoConfig, "-d"]);
  await waitForPort(env.MQTT_PORT);
}

async function start() {
  const env = parseConfig();
  ensureStateDirs();
  await startPostgres(env);
  await startMosquitto(env);
  console.info(`Native PostgreSQL ready on 127.0.0.1:${env.POSTGRES_PORT}; authenticated MQTT ready on ${env.MQTT_BIND_ADDRESS}:${env.MQTT_PORT}.`);
}

function stop() {
  if (postgresIsRunning()) run("pg_ctl", ["-D", postgresDir, "-m", "fast", "-w", "stop"]);
  if (mosquittoIsRunning()) {
    const pid = Number(fs.readFileSync(mosquittoPid, "utf8").trim());
    process.kill(pid, "SIGTERM");
  }
  console.info("FallWatch native PostgreSQL and MQTT services stopped; local data was retained.");
}

async function status() {
  const env = parseConfig();
  const postgres = postgresIsRunning() && !(await portIsAvailable(env.POSTGRES_PORT));
  const mqtt = mosquittoIsRunning() && !(await portIsAvailable(env.MQTT_PORT));
  console.info(`PostgreSQL ${postgres ? "running" : "stopped"}; MQTT ${mqtt ? "running" : "stopped"}.`);
  if (!postgres || !mqtt) process.exitCode = 1;
}

try {
  if (command === "start") await start();
  else if (command === "stop") stop();
  else if (command === "status") await status();
  else throw new Error("Usage: node scripts/native-infra.mjs <start|stop|status>");
} catch (error) {
  console.error(`Native infrastructure ${command} failed:`, error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
