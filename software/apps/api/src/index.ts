import { app } from "./app.js";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { config } from "./config.js";
import { pool } from "./db/pool.js";
import { startMqtt, stopMqtt } from "./mqtt/client.js";
import { verifyAccessToken } from "./domain/auth.js";
import { setRealtimeServer } from "./realtime.js";
import { apiListenHost } from "./server-host.js";

const server = createServer(app);
const io = new Server(server, { cors: { origin: config.nodeEnv === "production" ? config.corsOrigins : true } });
io.use(async (socket, next) => {
  try {
    const token = typeof socket.handshake.auth.token === "string" ? socket.handshake.auth.token : "";
    const user = verifyAccessToken(token);
    if (!user) return next(new Error("Unauthorized"));
    const result = await pool.query<{ id: string; role: "ADMIN" | "CAREGIVER" }>("SELECT id,role FROM users WHERE id=$1 AND active=TRUE", [user.id]);
    if (!result.rows[0]) return next(new Error("Unauthorized"));
    socket.data.user = result.rows[0];
    next();
  } catch {
    next(new Error("Authentication service unavailable"));
  }
});
io.on("connection", (socket) => {
  const user = socket.data.user as { id: string; role: "ADMIN" | "CAREGIVER" };
  socket.join(`session:${user.id}`);
  if (user.role === "ADMIN") socket.join("role:ADMIN");
  else socket.join(`user:${user.id}`);
});
setRealtimeServer(io);

const apiHost = apiListenHost(config.nodeEnv);
server.listen(config.apiPort, apiHost, () => {
  console.info(`FallWatch API listening on http://${apiHost}:${config.apiPort}`);
});

startMqtt();

async function shutdown(signal: string) {
  console.info(`${signal} received; shutting down services`);
  io.close(async () => {
    await stopMqtt();
    await pool.end();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGINT", () => { void shutdown("SIGINT"); });
process.on("SIGTERM", () => { void shutdown("SIGTERM"); });
