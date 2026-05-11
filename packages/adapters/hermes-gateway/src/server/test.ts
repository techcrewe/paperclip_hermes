import type {
  AdapterEnvironmentCheck,
  AdapterEnvironmentTestContext,
  AdapterEnvironmentTestResult,
} from "@paperclipai/adapter-utils";
import { asString, parseObject } from "@paperclipai/adapter-utils/server-utils";

function summarizeStatus(checks: AdapterEnvironmentCheck[]): AdapterEnvironmentTestResult["status"] {
  if (checks.some((c) => c.level === "error")) return "fail";
  if (checks.some((c) => c.level === "warn")) return "warn";
  return "pass";
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

async function probeHealth(url: string, apiToken: string | null, timeoutMs: number): Promise<"ok" | "unauthorized" | "failed"> {
  const controller = new AbortController();
  const handle = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = {};
    if (apiToken) headers.authorization = `Bearer ${apiToken}`;
    const response = await fetch(`${url}/health/detailed`, { headers, signal: controller.signal });
    if (response.status === 401 || response.status === 403) return "unauthorized";
    if (response.ok) return "ok";
    return "failed";
  } catch {
    return "failed";
  } finally {
    clearTimeout(handle);
  }
}

export async function testEnvironment(
  ctx: AdapterEnvironmentTestContext,
): Promise<AdapterEnvironmentTestResult> {
  const checks: AdapterEnvironmentCheck[] = [];
  const config = parseObject(ctx.config);
  const urlValue = asString(config.url, "").trim();

  if (!urlValue) {
    checks.push({
      code: "hermes_gateway_url_missing",
      level: "error",
      message: "Hermes gateway adapter requires a URL.",
      hint: "Set adapterConfig.url to http://host:8642",
    });
    return { adapterType: ctx.adapterType, status: summarizeStatus(checks), checks, testedAt: new Date().toISOString() };
  }

  let url: URL | null = null;
  try {
    url = new URL(urlValue);
  } catch {
    checks.push({
      code: "hermes_gateway_url_invalid",
      level: "error",
      message: `Invalid URL: ${urlValue}`,
    });
  }

  if (url && url.protocol !== "http:" && url.protocol !== "https:") {
    checks.push({
      code: "hermes_gateway_url_protocol_invalid",
      level: "error",
      message: `Unsupported URL protocol: ${url.protocol}`,
      hint: "Use http:// or https://.",
    });
  }

  if (url && (url.protocol === "http:" || url.protocol === "https:")) {
    checks.push({
      code: "hermes_gateway_url_valid",
      level: "info",
      message: `Configured gateway URL: ${url.toString()}`,
    });

    const apiToken = nonEmpty(config.apiToken) ?? nonEmpty(config.token);
    if (apiToken) {
      checks.push({
        code: "hermes_gateway_auth_present",
        level: "info",
        message: "API token is configured.",
      });
    } else {
      checks.push({
        code: "hermes_gateway_auth_missing",
        level: "warn",
        message: "No API token configured.",
        hint: "Set adapterConfig.apiToken if the agent has API_SERVER_KEY configured.",
      });
    }

    const baseUrl = urlValue.replace(/\/$/, "");
    try {
      const probeResult = await probeHealth(baseUrl, apiToken, 5_000);
      if (probeResult === "ok") {
        checks.push({
          code: "hermes_gateway_probe_ok",
          level: "info",
          message: "Health check passed.",
        });
      } else if (probeResult === "unauthorized") {
        checks.push({
          code: "hermes_gateway_probe_unauthorized",
          level: "error",
          message: "Health check returned 401/403.",
          hint: "Check adapterConfig.apiToken matches the agent's API_SERVER_KEY.",
        });
      } else {
        checks.push({
          code: "hermes_gateway_probe_failed",
          level: "warn",
          message: "Health check probe failed.",
          hint: "Verify network reachability from the Paperclip server to the agent URL.",
        });
      }
    } catch (err) {
      checks.push({
        code: "hermes_gateway_probe_error",
        level: "warn",
        message: err instanceof Error ? err.message : "Health probe failed",
      });
    }
  }

  return {
    adapterType: ctx.adapterType,
    status: summarizeStatus(checks),
    checks,
    testedAt: new Date().toISOString(),
  };
}
