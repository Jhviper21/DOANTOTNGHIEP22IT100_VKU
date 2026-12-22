export type MqttAck = (error: Error | number, reasonCode?: number) => void;

/** Acknowledge QoS 1 only after persistence finishes; permanently invalid payloads are rejected. */
export function acknowledgeAfterPersistence(
  persist: () => Promise<void>,
  isPermanentError: (error: unknown) => boolean,
  acknowledge: MqttAck,
) {
  void persist().then(
    () => acknowledge(0),
    (error: unknown) => {
      if (isPermanentError(error)) {
        acknowledge(0x80);
        return;
      }
      acknowledge(error instanceof Error ? error : new Error(String(error)));
    },
  );
}
