import "server-only";
import { SeverityNumber, type Logger } from "@opentelemetry/api-logs";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  BatchLogRecordProcessor,
  LoggerProvider,
} from "@opentelemetry/sdk-logs";
import { after } from "next/server";
import { config } from "@/lib/config";

// A dedicated logger whose only output is PostHog Logs. Only lines emitted
// through `logActivity` below are exported; the app's other logs (console,
// framework output) are not attached to it.
//
// To export more, call `getLogger()?.emit(...)` from the code you want to
// capture. The logger comes from this provider, not the global `logs` API.
let loggerProvider: LoggerProvider | null = null;

function getLoggerProvider(): LoggerProvider | null {
  // A missing token is already warned about by getPostHogClient().
  const token = config.posthogProjectToken;
  if (!token) return null;

  if (!loggerProvider) {
    loggerProvider = new LoggerProvider({
      resource: resourceFromAttributes({
        "service.name": "workbot",
        "deployment.environment.name": config.environment,
        "service.version": config.commit,
      }),
      processors: [
        new BatchLogRecordProcessor({
          exporter: new OTLPLogExporter({
            url: `${config.posthogHost}/i/v1/logs`,
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            timeoutMillis: 2000,
          }),
        }),
      ],
    });
  }
  return loggerProvider;
}

function getLogger(): Logger | null {
  return getLoggerProvider()?.getLogger("workbot") ?? null;
}

/**
 * Emits one structured log line to PostHog Logs and schedules a bounded flush
 * after the response is sent. Never throws and never waits on delivery.
 * Attributes must be ids and enums only: no titles, details or other user data.
 */
export function logActivity(
  body: string,
  attributes: Record<string, string | number | boolean> = {},
): void {
  try {
    const provider = getLoggerProvider();
    const logger = getLogger();
    if (!provider || !logger) return;

    logger.emit({
      body,
      severityNumber: SeverityNumber.INFO,
      severityText: "INFO",
      attributes,
    });

    // Route handlers and actions are torn down per invocation, so flush once
    // the response has gone out.
    after(() => provider.forceFlush().catch(() => {}));
  } catch {
    // Logging is best effort.
  }
}
