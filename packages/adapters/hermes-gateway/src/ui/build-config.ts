import type { CreateConfigValues } from "@paperclipai/adapter-utils";

export function buildHermesGatewayConfig(v: CreateConfigValues): Record<string, unknown> {
  const ac: Record<string, unknown> = {};
  if (v.url) ac.url = v.url;
  ac.timeoutSec = 300;
  ac.sessionKeyStrategy = "issue";
  return ac;
}
