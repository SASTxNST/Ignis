import express, { Request, Response, NextFunction } from "express";
import cors from "cors";
import path from "node:path";
import presetsRouter from "./routes/presets";
import simulateRouter from "./routes/simulate";
import { PRESETS } from "@ignis/physics-engine";

const app = express();
const PORT = process.env.PORT ? Number(process.env.PORT) : 4000;
const IS_PRODUCTION = process.env.NODE_ENV === "production";

// ---------------------------------------------------------------------------
// CORS
// ---------------------------------------------------------------------------
// CORS_ORIGIN is a comma-separated allowlist of permitted origins.
//
// In the default single-service deployment the UI is served from this same
// origin, so no cross-origin access is needed at all — production therefore
// denies by default. Previously an unset CORS_ORIGIN meant "allow every
// origin", which silently carried into production.
const corsOrigin = process.env.CORS_ORIGIN;
const allowedOrigins = corsOrigin
  ? corsOrigin
      .split(",")
      .map((o) => o.trim())
      .filter(Boolean)
  : [];

if (allowedOrigins.length > 0) {
  app.use(cors({ origin: allowedOrigins, optionsSuccessStatus: 200 }));
} else if (!IS_PRODUCTION) {
  // Dev convenience only: allows a frontend served from another port.
  app.use(cors());
} else {
  console.warn(
    "[ignis] CORS_ORIGIN is unset — cross-origin requests are denied. " +
      "Set it if the UI is served from a different origin than this API.",
  );
}

// ---------------------------------------------------------------------------
// Body parsing
// ---------------------------------------------------------------------------
app.use(express.json({ limit: "5mb" }));

// ---------------------------------------------------------------------------
// Request logging (structured, non-verbose)
// ---------------------------------------------------------------------------
app.use((req: Request, _res: Response, next: NextFunction) => {
  console.log(`[ignis] ${req.method} ${req.path}`);
  next();
});

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
app.get("/api/health", (_req: Request, res: Response) => {
  res.json({
    status: "ok",
    service: "ignis-backend",
    uptimeSeconds: Math.floor(process.uptime()),
    presetsAvailable: Object.keys(PRESETS),
    timestamp: new Date().toISOString(),
  });
});

app.use("/api/presets", presetsRouter);
app.use("/api/simulate", simulateRouter);

// ---------------------------------------------------------------------------
// Static frontend (single-service deployment)
// ---------------------------------------------------------------------------
// Serves the built SPA from the same origin as the API, so the frontend's
// relative "/api" base resolves without a proxy or CORS. Set FRONTEND_DIST to
// override the location. Skipped silently when the build is absent — in dev
// the Vite server owns the UI.
const frontendDist =
  process.env.FRONTEND_DIST ?? path.resolve(__dirname, "../../frontend/dist");

app.use(express.static(frontendDist));

// ---------------------------------------------------------------------------
// 404 / SPA fallback
// ---------------------------------------------------------------------------
// Unmatched /api paths are a genuine 404. Anything else is a client-side
// route, so hand back index.html and let the router resolve it. Ordering
// matters: this sits after the API routes so it can never shadow them.
app.use((req: Request, res: Response) => {
  if (req.path.startsWith("/api/")) {
    res.status(404).json({ error: "Endpoint not found" });
    return;
  }

  res.sendFile(path.join(frontendDist, "index.html"), (err) => {
    if (err) {
      res.status(404).json({ error: "Not found" });
    }
  });
});

// ---------------------------------------------------------------------------
// Global error handler
// ---------------------------------------------------------------------------
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  // Log the full error server-side; return only a generic message in
  // production. Echoing err.message surfaced raw internals to users — a failed
  // launch used to display the literal mathjs string "Maximum number of
  // iterations reached, try changing options".
  console.error("[ignis] Unhandled error:", err);
  res.status(500).json({
    error: "Internal Server Error",
    ...(IS_PRODUCTION ? {} : { message: err.message }),
  });
});

// ---------------------------------------------------------------------------
// Server startup
// ---------------------------------------------------------------------------
const server = app.listen(PORT, () => {
  console.log(`[ignis] Backend listening on http://localhost:${PORT}`);
});

// Socket-level time limits. These bound slow or stalled *clients*; they cannot
// interrupt a simulation already running, because simulateRocket is
// synchronous and blocks the event loop. Compute cost is bounded separately by
// SimulationOptions.wallClockBudgetMs, enforced inside the integrator.
server.requestTimeout = 60_000;
server.headersTimeout = 20_000;
server.keepAliveTimeout = 30_000;

// ---------------------------------------------------------------------------
// Graceful shutdown — drain in-flight requests before exiting
// ---------------------------------------------------------------------------
function shutdown(signal: string) {
  console.log(`[ignis] Received ${signal}, shutting down gracefully…`);
  server.close(() => {
    console.log("[ignis] All connections closed. Exiting.");
    process.exit(0);
  });
  // Force-exit if connections don't close within 10 s
  setTimeout(() => {
    console.error("[ignis] Shutdown timed out, forcing exit.");
    process.exit(1);
  }, 10_000);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT",  () => shutdown("SIGINT"));
