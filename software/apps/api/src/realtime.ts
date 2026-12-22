import type { Server } from "socket.io";
import { pool } from "./db/pool.js";

let realtime: Server | null = null;

export function setRealtimeServer(server: Server) {
  realtime = server;
}

export function revokeUserRealtime(userId: string) {
  realtime?.in(`session:${userId}`).disconnectSockets(true);
}

export function publishRealtime(event: string, payload: unknown) {
  if (!realtime) return;
  const deviceId = payload && typeof payload === "object" && "device_id" in payload
    ? String((payload as { device_id: unknown }).device_id)
    : "";
  if (!deviceId) {
    realtime.to("role:ADMIN").emit(event, payload);
    return;
  }
  void pool.query<{ user_id: string | null }>("SELECT user_id FROM devices WHERE device_id=$1", [deviceId])
    .then(({ rows }) => {
      realtime?.to("role:ADMIN").emit(event, payload);
      const userId = rows[0]?.user_id;
      if (userId) realtime?.to(`user:${userId}`).emit(event, payload);
    })
    .catch((error: unknown) => console.error("Realtime event delivery failed:", error));
}
