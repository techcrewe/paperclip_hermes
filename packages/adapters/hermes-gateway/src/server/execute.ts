import type {
  AdapterExecutionContext,
  AdapterExecutionResult,
} from "@paperclipai/adapter-utils";
import {
  asNumber,
  asString,
  buildPaperclipEnv,
  parseObject,
  readPaperclipIssueWorkModeFromContext,
  renderPaperclipWakePrompt,
  stringifyPaperclipWakePayload,
} from "@paperclipai/adapter-utils/server-utils";

type SessionKeyStrategy = "fixed" | "issue" | "run";

type WakePayload = {
  runId: string;
  agentId: string;
  companyId: string;
  taskId: string | null;
  issueId: string | null;
  wakeReason: string | null;
  wakeCommentId: string | null;
  approvalId: string | null;
  approvalStatus: string | null;
  issueIds: string[];
};

type HermesSSEEvent = {
  event: string;
  run_id: string;
  timestamp: number;
  [key: string]: unknown;
};

const DEFAULT_CLAIMED_API_KEY_PATH = "~/.hermes/workspace/paperclip-claimed-api-key.json";

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function normalizeUrl(input: string): URL | null {
  try {
    return new URL(input);
  } catch {
    return null;
  }
}

function normalizeSessionKeyStrategy(value: unknown): SessionKeyStrategy {
  const normalized = asString(value, "issue").trim().toLowerCase();
  if (normalized === "fixed" || normalized === "run") return normalized;
  return "issue";
}

function prefixSessionKey(sessionKey: string, agentId: string | null): string {
  if (!agentId || sessionKey.startsWith("agent:")) return sessionKey;
  return `agent:${agentId}:${sessionKey}`;
}

function resolveSessionKey(input: {
  strategy: SessionKeyStrategy;
  configuredSessionKey: string | null;
  agentId: string | null;
  runId: string;
  issueId: string | null;
}): string {
  const fallback = input.configuredSessionKey ?? "paperclip";
  if (input.strategy === "run") {
    return prefixSessionKey(`paperclip:run:${input.runId}`, input.agentId);
  }
  if (input.strategy === "issue" && input.issueId) {
    return prefixSessionKey(`paperclip:issue:${input.issueId}`, input.agentId);
  }
  return prefixSessionKey(fallback, input.agentId);
}

function buildWakePayload(ctx: AdapterExecutionContext): WakePayload {
  const { runId, agent, context } = ctx;
  return {
    runId,
    agentId: agent.id,
    companyId: agent.companyId,
    taskId: nonEmpty(context.taskId) ?? nonEmpty(context.issueId),
    issueId: nonEmpty(context.issueId),
    wakeReason: nonEmpty(context.wakeReason),
    wakeCommentId: nonEmpty(context.wakeCommentId) ?? nonEmpty(context.commentId),
    approvalId: nonEmpty(context.approvalId),
    approvalStatus: nonEmpty(context.approvalStatus),
    issueIds: Array.isArray(context.issueIds)
      ? context.issueIds.filter(
          (v): v is string => typeof v === "string" && v.trim().length > 0,
        )
      : [],
  };
}

function buildPaperclipEnvForWake(
  ctx: AdapterExecutionContext,
  wakePayload: WakePayload,
): Record<string, string> {
  const paperclipApiUrlOverride = nonEmpty(ctx.config.paperclipApiUrl);
  const paperclipEnv: Record<string, string> = {
    ...buildPaperclipEnv(ctx.agent),
    PAPERCLIP_RUN_ID: ctx.runId,
  };
  if (paperclipApiUrlOverride) {
    try {
      const parsed = new URL(paperclipApiUrlOverride);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        paperclipEnv.PAPERCLIP_API_URL = parsed.toString();
      }
    } catch {
      // ignore invalid URL
    }
  }
  if (wakePayload.taskId) paperclipEnv.PAPERCLIP_TASK_ID = wakePayload.taskId;
  const issueWorkMode = readPaperclipIssueWorkModeFromContext(ctx.context);
  if (issueWorkMode) paperclipEnv.PAPERCLIP_ISSUE_WORK_MODE = issueWorkMode;
  if (wakePayload.wakeReason) paperclipEnv.PAPERCLIP_WAKE_REASON = wakePayload.wakeReason;
  if (wakePayload.wakeCommentId) paperclipEnv.PAPERCLIP_WAKE_COMMENT_ID = wakePayload.wakeCommentId;
  if (wakePayload.approvalId) paperclipEnv.PAPERCLIP_APPROVAL_ID = wakePayload.approvalId;
  if (wakePayload.approvalStatus) paperclipEnv.PAPERCLIP_APPROVAL_STATUS = wakePayload.approvalStatus;
  if (wakePayload.issueIds.length > 0) {
    paperclipEnv.PAPERCLIP_LINKED_ISSUE_IDS = wakePayload.issueIds.join(",");
  }
  return paperclipEnv;
}

function buildWakeText(
  payload: WakePayload,
  paperclipEnv: Record<string, string>,
  structuredWakePrompt: string,
  claimedApiKeyPath: string,
): string {
  const orderedKeys = [
    "PAPERCLIP_RUN_ID",
    "PAPERCLIP_AGENT_ID",
    "PAPERCLIP_COMPANY_ID",
    "PAPERCLIP_API_URL",
    "PAPERCLIP_TASK_ID",
    "PAPERCLIP_WAKE_REASON",
    "PAPERCLIP_WAKE_COMMENT_ID",
    "PAPERCLIP_APPROVAL_ID",
    "PAPERCLIP_APPROVAL_STATUS",
    "PAPERCLIP_LINKED_ISSUE_IDS",
  ];

  const envLines: string[] = [];
  for (const key of orderedKeys) {
    const value = paperclipEnv[key];
    if (!value) continue;
    envLines.push(`${key}=${value}`);
  }

  const issueIdHint = payload.taskId ?? payload.issueId ?? "";
  const apiBaseHint = paperclipEnv.PAPERCLIP_API_URL ?? "<set PAPERCLIP_API_URL>";

  const lines = [
    "Paperclip wake event for a cloud adapter.",
    "",
    "Run this procedure now. Do not guess undocumented endpoints and do not ask for additional heartbeat docs.",
    "",
    "Set these values in your run context:",
    ...envLines,
    `PAPERCLIP_API_KEY=<token from ${claimedApiKeyPath}>`,
    "",
    `Load PAPERCLIP_API_KEY from ${claimedApiKeyPath} (the token you saved after claim-api-key).`,
    "",
    `api_base=${apiBaseHint}`,
    `task_id=${payload.taskId ?? ""}`,
    `issue_id=${payload.issueId ?? ""}`,
    `wake_reason=${payload.wakeReason ?? ""}`,
    `wake_comment_id=${payload.wakeCommentId ?? ""}`,
    `approval_id=${payload.approvalId ?? ""}`,
    `approval_status=${payload.approvalStatus ?? ""}`,
    `linked_issue_ids=${payload.issueIds.join(",")}`,
    "",
    "HTTP rules:",
    "- Use Authorization: Bearer $PAPERCLIP_API_KEY on every API call.",
    "- Use X-Paperclip-Run-Id: $PAPERCLIP_RUN_ID on every mutating API call.",
    "- Use only /api endpoints listed below.",
    "- Do NOT call guessed endpoints.",
    "",
    "Workflow:",
    "1) GET /api/agents/me",
    `2) Determine issueId: PAPERCLIP_TASK_ID if present, otherwise issue_id (${issueIdHint}).`,
    "3) If issueId exists:",
    "   - POST /api/issues/{issueId}/checkout with {\"agentId\":\"$PAPERCLIP_AGENT_ID\",\"expectedStatuses\":[\"todo\",\"backlog\",\"blocked\",\"in_review\"]}",
    "   - GET /api/issues/{issueId}",
    "   - GET /api/issues/{issueId}/comments",
    "   - Execute the issue instructions exactly.",
    "   - Leave durable progress with a clear next action.",
    "   - If blocked, PATCH /api/issues/{issueId} with {\"status\":\"blocked\",\"comment\":\"...\"}.",
    "   - PATCH /api/issues/{issueId} with {\"status\":\"done\",\"comment\":\"what changed and why\"}.",
    "4) If issueId does not exist:",
    "   - GET /api/companies/$PAPERCLIP_COMPANY_ID/issues?assigneeAgentId=$PAPERCLIP_AGENT_ID&status=todo,in_progress,in_review,blocked",
    "   - Pick in_progress first, then todo, then execute step 3.",
    "",
    "Useful endpoints:",
    "- POST /api/issues/{issueId}/comments",
    "- PATCH /api/issues/{issueId}",
    "- POST /api/companies/{companyId}/issues",
    ...(structuredWakePrompt ? ["", structuredWakePrompt] : []),
    "",
    "Complete the workflow in this run.",
  ];
  return lines.join("\n");
}

function buildResultError(
  errorCode: string,
  errorMessage: string,
  timedOut = false,
): AdapterExecutionResult {
  return { exitCode: 1, signal: null, timedOut, errorMessage, errorCode };
}

async function stopRun(
  baseUrl: string,
  runId: string,
  authHeaders: Record<string, string>,
): Promise<void> {
  try {
    await fetch(`${baseUrl}/v1/runs/${runId}/stop`, {
      method: "POST",
      headers: authHeaders,
    });
  } catch {
    // best-effort stop; ignore errors
  }
}

export async function execute(ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> {
  const urlValue = asString(ctx.config.url, "").trim();
  if (!urlValue) {
    return buildResultError("hermes_gateway_url_missing", "Hermes gateway adapter missing url");
  }

  const parsedUrl = normalizeUrl(urlValue);
  if (!parsedUrl) {
    return buildResultError("hermes_gateway_url_invalid", `Invalid gateway URL: ${urlValue}`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return buildResultError(
      "hermes_gateway_url_protocol",
      `Unsupported gateway URL protocol: ${parsedUrl.protocol}. Use http:// or https://.`,
    );
  }

  const baseUrl = urlValue.replace(/\/$/, "");
  const timeoutSec = Math.max(0, Math.floor(asNumber(ctx.config.timeoutSec, 300)));
  const timeoutMs = timeoutSec > 0 ? timeoutSec * 1000 : 0;

  const apiToken = nonEmpty(ctx.config.apiToken) ?? nonEmpty(ctx.config.token);
  const claimedApiKeyPath =
    nonEmpty(ctx.config.claimedApiKeyPath) ?? DEFAULT_CLAIMED_API_KEY_PATH;

  const authHeaders: Record<string, string> = {};
  if (apiToken) authHeaders.authorization = `Bearer ${apiToken}`;

  const sessionKeyStrategy = normalizeSessionKeyStrategy(ctx.config.sessionKeyStrategy);
  const configuredSessionKey = nonEmpty(ctx.config.sessionKey);
  const wakePayload = buildWakePayload(ctx);
  const sessionKey = resolveSessionKey({
    strategy: sessionKeyStrategy,
    configuredSessionKey,
    agentId: nonEmpty(ctx.config.agentId),
    runId: ctx.runId,
    issueId: wakePayload.issueId,
  });

  const paperclipEnv = buildPaperclipEnvForWake(ctx, wakePayload);
  const structuredWakePrompt = renderPaperclipWakePrompt(ctx.context.paperclipWake);
  const structuredWakeJson = stringifyPaperclipWakePayload(ctx.context.paperclipWake);

  const wakeText = buildWakeText(
    wakePayload,
    paperclipEnv,
    structuredWakeJson
      ? `${structuredWakePrompt}\nStructured wake payload JSON:\n\`\`\`json\n${structuredWakeJson}\n\`\`\``
      : structuredWakePrompt,
    claimedApiKeyPath,
  );

  if (ctx.onMeta) {
    await ctx.onMeta({
      adapterType: "hermes_gateway",
      command: "hermes",
      commandArgs: ["http", baseUrl, "runs"],
      context: ctx.context,
    });
  }

  await ctx.onLog("stdout", `[hermes-gateway] connecting to ${baseUrl}\n`);

  // Abort controller for timeout
  const controller = new AbortController();
  let timedOut = false;
  const timeoutHandle =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  let runId: string | null = null;

  try {
    // Step 1: POST /v1/runs — start the run
    const startBody: Record<string, unknown> = {
      input: wakeText,
      session_id: sessionKey,
    };

    const startResponse = await fetch(`${baseUrl}/v1/runs`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...authHeaders,
        "x-hermes-session-key": sessionKey,
      },
      body: JSON.stringify(startBody),
      signal: controller.signal,
    });

    if (!startResponse.ok) {
      const body = await startResponse.text().catch(() => "");
      return buildResultError(
        "hermes_gateway_start_failed",
        `Failed to start run (HTTP ${startResponse.status}): ${body}`,
      );
    }

    const startData = (await startResponse.json()) as Record<string, unknown>;
    runId = nonEmpty(startData.run_id);
    if (!runId) {
      return buildResultError(
        "hermes_gateway_no_run_id",
        "Hermes gateway did not return a run_id",
      );
    }

    await ctx.onLog("stdout", `[hermes-gateway] run started runId=${runId}\n`);

    // Step 2: GET /v1/runs/{run_id}/events — SSE stream
    const sseResponse = await fetch(`${baseUrl}/v1/runs/${runId}/events`, {
      headers: {
        accept: "text/event-stream",
        ...authHeaders,
      },
      signal: controller.signal,
    });

    if (!sseResponse.ok) {
      return buildResultError(
        "hermes_gateway_sse_failed",
        `Failed to open event stream (HTTP ${sseResponse.status})`,
      );
    }

    if (!sseResponse.body) {
      return buildResultError("hermes_gateway_no_body", "SSE response had no body");
    }

    // Step 3: Read SSE stream
    const reader = sseResponse.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const assistantChunks: string[] = [];
    let finalStatus: "completed" | "failed" | "cancelled" | null = null;
    let finalOutput: string | null = null;
    let finalError: string | null = null;
    let finalUsage: { inputTokens: number; outputTokens: number } | undefined;

    outerRead: while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const jsonStr = line.slice(6).trim();
        if (!jsonStr) continue;

        let event: HermesSSEEvent;
        try {
          event = JSON.parse(jsonStr) as HermesSSEEvent;
        } catch {
          continue;
        }

        const eventType = nonEmpty(event.event);
        if (!eventType) continue;

        if (eventType === "message.delta") {
          const delta = nonEmpty(event.delta);
          if (delta) {
            assistantChunks.push(delta);
            await ctx.onLog(
              "stdout",
              `[hermes-gateway:event] run=${runId} stream=assistant data=${JSON.stringify({ delta })}\n`,
            );
          }
        } else if (eventType === "tool.started") {
          await ctx.onLog(
            "stdout",
            `[hermes-gateway:event] run=${runId} stream=tool.started data=${JSON.stringify({ tool: event.tool, preview: event.preview })}\n`,
          );
        } else if (eventType === "tool.completed") {
          await ctx.onLog(
            "stdout",
            `[hermes-gateway:event] run=${runId} stream=tool.completed data=${JSON.stringify({ tool: event.tool, duration: event.duration, error: event.error })}\n`,
          );
        } else if (eventType === "reasoning.available") {
          await ctx.onLog(
            "stdout",
            `[hermes-gateway:event] run=${runId} stream=reasoning data=${JSON.stringify({ text: event.text })}\n`,
          );
        } else if (eventType === "approval.request") {
          await ctx.onLog(
            "stdout",
            `[hermes-gateway:event] run=${runId} stream=approval.request data=${JSON.stringify({ choices: event.choices })}\n`,
          );
        } else if (eventType === "approval.responded") {
          await ctx.onLog(
            "stdout",
            `[hermes-gateway:event] run=${runId} stream=approval.responded data=${JSON.stringify({ choice: event.choice })}\n`,
          );
        } else if (eventType === "run.completed") {
          finalStatus = "completed";
          finalOutput = nonEmpty(event.output);
          const usageRecord = asRecord(event.usage);
          if (usageRecord) {
            const inputTokens = asNumber(usageRecord.input_tokens, 0);
            const outputTokens = asNumber(usageRecord.output_tokens, 0);
            if (inputTokens > 0 || outputTokens > 0) {
              finalUsage = { inputTokens, outputTokens };
            }
          }
          await ctx.onLog(
            "stdout",
            `[hermes-gateway] run completed runId=${runId} status=ok\n`,
          );
          break outerRead;
        } else if (eventType === "run.failed") {
          finalStatus = "failed";
          finalError = nonEmpty(event.error) ?? "hermes run failed";
          await ctx.onLog("stderr", `[hermes-gateway] run failed: ${finalError}\n`);
          break outerRead;
        } else if (eventType === "run.cancelled") {
          finalStatus = "cancelled";
          await ctx.onLog("stdout", `[hermes-gateway] run cancelled runId=${runId}\n`);
          break outerRead;
        }
      }
    }

    reader.releaseLock();

    if (finalStatus === null) {
      return buildResultError(
        "hermes_gateway_stream_closed",
        "SSE stream closed without a terminal run event",
      );
    }

    if (finalStatus === "failed") {
      return buildResultError(
        "hermes_gateway_run_failed",
        finalError ?? "hermes run failed",
      );
    }

    if (finalStatus === "cancelled") {
      return buildResultError("hermes_gateway_run_cancelled", "hermes run was cancelled");
    }

    const summary = assistantChunks.join("").trim() || finalOutput || null;

    return {
      exitCode: 0,
      signal: null,
      timedOut: false,
      provider: "hermes",
      ...(finalUsage ? { usage: finalUsage } : {}),
      ...(summary ? { summary } : {}),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);

    if (timedOut || (err instanceof Error && err.name === "AbortError")) {
      await ctx.onLog(
        "stderr",
        `[hermes-gateway] run timed out after ${timeoutSec}s\n`,
      );
      if (runId) {
        await stopRun(baseUrl, runId, authHeaders);
      }
      return buildResultError(
        "hermes_gateway_timeout",
        `Hermes gateway run timed out after ${timeoutSec}s`,
        true,
      );
    }

    await ctx.onLog("stderr", `[hermes-gateway] request failed: ${message}\n`);
    return buildResultError("hermes_gateway_request_failed", message);
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}
