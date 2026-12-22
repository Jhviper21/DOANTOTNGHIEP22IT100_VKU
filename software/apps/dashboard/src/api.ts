import type { ActivityCount, ActivityRecord, Alert, DailyAlertCount, Device, FallEvent, HealthStatus, StatisticsOverview, Telemetry, TelemetryCursor, TinyMlTrainingReport, User, UserRole } from "./types";

async function getJson<T>(path: string, acceptedErrorStatuses: number[] = []): Promise<T> {
  const response = await fetch(path, { headers: { Accept: "application/json", ...authHeader() }, cache: "no-store" });
  expireSessionIfNeeded(response);
  if (!response.ok && !acceptedErrorStatuses.includes(response.status)) throw new Error(`API ${response.status}`);
  return response.json() as Promise<T>;
}

export const api = {
  login: async (email: string, password: string) => {
    const response = await fetch("/api/v1/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
    const result = await response.json() as { token?: string; user?: { name: string }; error?: string };
    if (!response.ok || !result.token || !result.user) throw new Error(result.error ?? "Sign-in failed");
    localStorage.setItem("fallwatch-token", result.token);
    return result.user;
  },
  register: async (input: { name: string; email: string; password: string }) => {
    const response = await fetch("/api/v1/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
    const result = await response.json() as { token?: string; user?: { name: string }; error?: string };
    if (!response.ok || !result.token || !result.user) throw new Error(result.error ?? "Registration failed");
    localStorage.setItem("fallwatch-token", result.token);
    return result.user;
  },
  device: () => getJson<{ device: Device | null }>("/api/v1/devices/latest"),
  currentUser: () => getJson<{ user: { id: string; name: string; email: string; role: UserRole } }>("/api/v1/auth/me"),
  devices: () => getJson<{ devices: Device[] }>("/api/v1/devices"),
  users: () => getJson<{ users: User[] }>("/api/v1/users"),
  activities: (filters: { deviceId?: string; fromDate?: string; toDate?: string; limit?: number } = {}) => {
    const query = new URLSearchParams({ limit: String(filters.limit ?? 100) });
    if (filters.deviceId) query.set("device_id", filters.deviceId);
    if (filters.fromDate) query.set("from_date", filters.fromDate);
    if (filters.toDate) query.set("to_date", filters.toDate);
    return getJson<{ activities: ActivityRecord[] }>(`/api/v1/activities?${query}`);
  },
  statistics: (deviceId?: string) => getJson<{ statistics: StatisticsOverview }>(`/api/v1/statistics/overview${deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : ""}`),
  activityStatistics: (deviceId?: string) => getJson<{ statistics: ActivityCount[] }>(`/api/v1/statistics/activities${deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : ""}`),
  alertStatistics: (deviceId?: string) => getJson<{ statistics: DailyAlertCount[] }>(`/api/v1/statistics/alerts${deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : ""}`),
  createDevice: async (device_id: string, display_name: string, user_id?: string) => {
    const response = await fetch("/api/v1/devices", { method: "POST", headers: { "Content-Type": "application/json", ...authHeader() }, body: JSON.stringify({ device_id, display_name, ...(user_id ? { user_id } : {}) }) });
    expireSessionIfNeeded(response);
    const result = await response.json() as { error?: string };
    if (!response.ok) throw new Error(result.error ?? "Could not create the device");
  },
  createUser: async (input: { name: string; email: string; password: string; role: "ADMIN" | "CAREGIVER" }) => {
    const response = await fetch("/api/v1/users", { method: "POST", headers: { "Content-Type": "application/json", ...authHeader() }, body: JSON.stringify(input) });
    expireSessionIfNeeded(response);
    const result = await response.json() as { error?: string };
    if (!response.ok) throw new Error(result.error ?? "Could not create the account");
  },
  setUserActive: async (id: string, active: boolean) => {
    const response = await fetch(`/api/v1/users/${encodeURIComponent(id)}/active`, { method: "PATCH", headers: { "Content-Type": "application/json", ...authHeader() }, body: JSON.stringify({ active }) });
    expireSessionIfNeeded(response);
    const result = await response.json() as { error?: string };
    if (!response.ok) throw new Error(result.error ?? "Could not update the account");
  },
  telemetry: (deviceId?: string, limit = 48, before?: TelemetryCursor) => {
    const query = new URLSearchParams({ limit: String(limit) });
    if (deviceId) query.set("device_id", deviceId);
    if (before) {
      query.set("before_recorded_at", before.recorded_at);
      query.set("before_id", before.id);
    }
    return getJson<{ readings: Telemetry[]; has_more: boolean; next_cursor: TelemetryCursor | null }>(`/api/v1/telemetry?${query}`);
  },
  events: (deviceId?: string) => getJson<{ events: FallEvent[] }>(`/api/v1/events?limit=50${deviceId ? `&device_id=${encodeURIComponent(deviceId)}` : ""}`),
  alerts: (status?: "UNRESOLVED" | "RESOLVED", deviceId?: string) => getJson<{ alerts: Alert[] }>(`/api/v1/alerts?limit=200${status ? `&status=${status}` : ""}${deviceId ? `&device_id=${encodeURIComponent(deviceId)}` : ""}`),
  resolveAlert: async (id: string) => {
    const response = await fetch(`/api/v1/alerts/${encodeURIComponent(id)}/resolve`, { method: "PATCH", headers: authHeader() });
    expireSessionIfNeeded(response);
    if (!response.ok) {
      const result = await response.json() as { error?: string };
      throw new Error(result.error ?? "Could not resolve the alert");
    }
  },
  // A 503 health response still carries the MQTT/database state; keep dashboard data visible during broker outages.
  health: () => getJson<HealthStatus>("/api/v1/health", [503]),
  tinymlReport: () => getJson<TinyMlTrainingReport>("/api/v1/tinyml/report"),
  acknowledge: async (id: string) => {
    const response = await fetch(`/api/v1/events/${encodeURIComponent(id)}/ack`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...authHeader() },
      body: JSON.stringify({ acknowledged_by: "Caregiver" }),
    });
    expireSessionIfNeeded(response);
    if (!response.ok) throw new Error("Could not acknowledge the alert");
  },
};

export function authHeader(): Record<string, string> {
  const token = localStorage.getItem("fallwatch-token");
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function expireSessionIfNeeded(response: Response) {
  if (response.status !== 401) return;
  localStorage.removeItem("fallwatch-token");
  window.dispatchEvent(new Event("fallwatch:unauthorized"));
}
