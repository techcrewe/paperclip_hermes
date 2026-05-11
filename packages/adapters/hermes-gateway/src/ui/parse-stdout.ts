import type { TranscriptEntry } from "@paperclipai/adapter-utils";

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function parseEventLine(line: string, ts: string): TranscriptEntry[] {
  const match = line.match(/^\[hermes-gateway:event\]\s+run=([^\s]+)\s+stream=([^\s]+)\s+data=(.*)$/s);
  if (!match) return [{ kind: "stdout", ts, text: line }];

  const stream = asString(match[2]).toLowerCase();
  const data = asRecord(safeJsonParse(asString(match[3]).trim()));

  if (stream === "assistant") {
    const delta = asString(data?.delta);
    if (delta.length > 0) return [{ kind: "assistant", ts, text: delta, delta: true }];
    return [];
  }

  if (stream === "tool.started") {
    const tool = asString(data?.tool);
    const preview = asString(data?.preview);
    const text = preview ? `${tool}: ${preview}` : tool;
    return text ? [{ kind: "system", ts, text }] : [];
  }

  if (stream === "tool.completed") {
    const tool = asString(data?.tool);
    const err = data?.error;
    const text = err ? `${tool} failed` : `${tool} done`;
    return tool ? [{ kind: "system", ts, text }] : [];
  }

  if (stream === "reasoning") {
    const text = asString(data?.text);
    return text ? [{ kind: "system", ts, text }] : [];
  }

  if (stream === "approval.request") {
    return [{ kind: "system", ts, text: "Approval required" }];
  }

  return [];
}

export function parseHermesGatewayStdoutLine(line: string, ts: string): TranscriptEntry[] {
  const trimmed = line.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith("[hermes-gateway:event]")) {
    return parseEventLine(trimmed, ts);
  }

  if (trimmed.startsWith("[hermes-gateway]")) {
    return [{ kind: "system", ts, text: trimmed.replace(/^\[hermes-gateway\]\s*/, "") }];
  }

  return [{ kind: "stdout", ts, text: line }];
}
