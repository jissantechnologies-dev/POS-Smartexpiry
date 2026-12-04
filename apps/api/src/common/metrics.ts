import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { Counter, Histogram, Registry, collectDefaultMetrics } from "prom-client";

/**
 * Prometheus metrics (Phase 11). Request latency by route pattern (never the raw URL, so ids don't
 * explode the label set), plus Node process metrics. The design's targets: p95 under 300 ms for
 * reads, under 600 ms for writes.
 *
 * Served at /metrics, outside /api/v1, so Caddy never proxies it to the internet. It needs a bearer
 * token (METRICS_TOKEN); without one it's off in production and open in development.
 */
export const registry = new Registry();
collectDefaultMetrics({ register: registry, prefix: "se_" });

const duration = new Histogram({
  name: "se_http_request_duration_seconds",
  help: "API request duration by method, route pattern and status class",
  labelNames: ["method", "route", "status"] as const,
  buckets: [0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.45, 0.6, 1, 2, 5],
  registers: [registry],
});
const errors = new Counter({
  name: "se_http_server_errors_total",
  help: "Responses with a 5xx status",
  labelNames: ["route"] as const,
  registers: [registry],
});

/** Times every request; the route label is Express's matched pattern, e.g. /api/v1/sales/:id. */
export function metricsMiddleware(req: Request, res: Response, next: NextFunction) {
  const end = duration.startTimer();
  res.on("finish", () => {
    const route = req.route?.path ? `${req.baseUrl}${String(req.route.path)}` : "unmatched";
    const status = `${Math.floor(res.statusCode / 100)}xx`;
    end({ method: req.method, route, status });
    if (res.statusCode >= 500) errors.inc({ route });
  });
  next();
}

export function metricsHandler(token: string | null, isProduction: boolean) {
  const expected = token ? Buffer.from(`Bearer ${token}`) : null;
  return async (req: Request, res: Response) => {
    if (!expected && isProduction) { res.status(404).end(); return; }
    if (expected) {
      const got = Buffer.from(req.headers.authorization ?? "");
      if (got.length !== expected.length || !timingSafeEqual(got, expected)) { res.status(401).end(); return; }
    }
    res.setHeader("Content-Type", registry.contentType);
    res.setHeader("Cache-Control", "no-store");
    res.end(await registry.metrics());
  };
}
