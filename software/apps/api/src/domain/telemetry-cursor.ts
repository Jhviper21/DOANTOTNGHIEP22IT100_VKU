export interface TelemetryCursor {
  recorded_at: string;
  id: string;
}

export function parseTelemetryCursor(recordedAt: unknown, id: unknown): TelemetryCursor | null | false {
  if (recordedAt === undefined && id === undefined) return null;
  if (typeof recordedAt !== "string" || typeof id !== "string" || id.length > 19 || !/^\d+$/.test(id)) return false;
  const timestamp = new Date(recordedAt);
  if (!Number.isFinite(timestamp.getTime()) || BigInt(id) <= 0n || BigInt(id) > 9_223_372_036_854_775_807n) return false;
  return { recorded_at: timestamp.toISOString(), id };
}
