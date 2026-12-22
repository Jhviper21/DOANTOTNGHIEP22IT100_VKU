export type NodeEnvironment = "development" | "test" | "production";

export function apiListenHost(environment: NodeEnvironment): "127.0.0.1" | "0.0.0.0" {
  return environment === "production" ? "0.0.0.0" : "127.0.0.1";
}
