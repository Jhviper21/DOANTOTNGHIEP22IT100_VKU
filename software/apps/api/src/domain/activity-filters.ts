export interface ActivityFilters {
  deviceId: string | null;
  fromDate: string | null;
  toDate: string | null;
}

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function parseActivityFilters(deviceId: unknown, fromDate: unknown, toDate: unknown): ActivityFilters | false {
  if (deviceId !== undefined && (typeof deviceId !== "string" || deviceId.length > 64 || !/^[A-Za-z0-9_-]+$/.test(deviceId))) return false;
  if (fromDate !== undefined && !isCalendarDate(fromDate)) return false;
  if (toDate !== undefined && !isCalendarDate(toDate)) return false;
  if (typeof fromDate === "string" && typeof toDate === "string" && fromDate > toDate) return false;
  return {
    deviceId: typeof deviceId === "string" ? deviceId : null,
    fromDate: typeof fromDate === "string" ? fromDate : null,
    toDate: typeof toDate === "string" ? toDate : null,
  };
}
