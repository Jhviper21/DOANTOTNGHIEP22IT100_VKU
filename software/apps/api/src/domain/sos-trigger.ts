import type { SessionUser } from "./auth.js";
import type { SosInput } from "./telemetry.js";

type SavedSos = { id: string; duplicate: boolean };

type TriggerSosDependencies = {
  canAccessDevice: (deviceId: string, userId: string) => Promise<boolean>;
  save: (input: SosInput) => Promise<SavedSos>;
};

export async function triggerCaregiverSos(input: SosInput, user: SessionUser, dependencies: TriggerSosDependencies) {
  if (user.role !== "ADMIN" && !(await dependencies.canAccessDevice(input.device_id, user.id))) {
    return { status: 404 as const };
  }

  const saved = await dependencies.save(input);
  return {
    status: saved.duplicate ? 200 as const : 201 as const,
    saved,
    shouldBroadcast: !saved.duplicate,
    realtimeAlert: saved.duplicate ? null : {
      ...input,
      type: "SOS" as const,
      source: "CAREGIVER" as const,
      id: saved.id,
      status: "UNRESOLVED" as const,
    },
  };
}
