import { Router, Response } from "express";
import {
  simulateRocket,
  RocketConfigError,
  SimulationTimeoutError,
  PRESETS,
  RocketConfig,
} from "@ignis/physics-engine";
import { validateRocketConfig } from "../validator";
import { saveSimulationRun, getSimulationRun, getSimulationHistorySummary } from "../storage";

const router = Router();

/**
 * Per-request compute budget, overridable at deploy time without a rebuild.
 * Enforced inside the integrator — see SimulationOptions.wallClockBudgetMs.
 */
const SIMULATION_BUDGET_MS = process.env.SIMULATION_BUDGET_MS
  ? Number(process.env.SIMULATION_BUDGET_MS)
  : undefined;

const simOptions = SIMULATION_BUDGET_MS !== undefined && Number.isFinite(SIMULATION_BUDGET_MS)
  ? { wallClockBudgetMs: SIMULATION_BUDGET_MS }
  : {};


/**
 * Logs the real failure server-side and returns a safe 500 body.
 *
 * Engine exceptions carry internal detail (solver messages, stack context)
 * that should not reach clients in production; the message is only echoed
 * outside production to keep local debugging usable.
 */
function serverError(res: Response, headline: string, err: unknown): void {
  // A run that blew its wall-clock budget is a client-side cost problem, not
  // a server fault: 503 with a retry hint rather than a generic 500.
  if (err instanceof SimulationTimeoutError) {
    console.warn(`[ignis] ${headline} — ${err.message}`);
    res.status(503).json({
      error: "Simulation timed out.",
      details: "This configuration is too expensive to simulate. Try fewer stages or a shorter burn time.",
    });
    return;
  }

  console.error(`[ignis] ${headline}`, err);
  const body: { error: string; details?: string } = { error: headline };
  if (process.env.NODE_ENV !== "production") {
    body.details = err instanceof Error ? err.message : String(err);
  }
  res.status(500).json(body);
}


// ---------------------------------------------------------------------------
// GET /api/simulate/history — list recent simulation runs (summaries only)
// ---------------------------------------------------------------------------
router.get("/history", (_req, res) => {
  res.json(getSimulationHistorySummary());
});

// ---------------------------------------------------------------------------
// GET /api/simulate/:runId — retrieve a previously saved simulation run
// ---------------------------------------------------------------------------
router.get("/:runId", (req, res) => {
  const stored = getSimulationRun(req.params.runId);
  if (!stored) {
    res.status(404).json({ error: `Simulation run not found for id "${req.params.runId}"` });
    return;
  }
  res.json({ runId: stored.runId, createdAt: stored.createdAt, ...stored.run });
});

// ---------------------------------------------------------------------------
// POST /api/simulate — body: RocketConfig → returns a full SimulationRun
// ---------------------------------------------------------------------------
router.post("/", (req, res) => {
  // Pre-flight validation: surface field-level errors before hitting the engine
  const validationErrors = validateRocketConfig(req.body);
  if (validationErrors.length > 0) {
    res.status(400).json({ error: "Invalid rocket configuration.", details: validationErrors });
    return;
  }

  try {
    // simulateRocket() is the Phase 11 public API (validates + simulates).
    // It will also throw RocketConfigError for any edge case the pre-flight
    // check missed (e.g. config mutated between check and call).
    const run = simulateRocket(req.body as RocketConfig, simOptions);
    const stored = saveSimulationRun(run);
    res.json({ runId: stored.runId, createdAt: stored.createdAt, ...run });
  } catch (err) {
    if (err instanceof RocketConfigError) {
      res.status(400).json({ error: "Invalid rocket configuration.", details: err.errors });
    } else {
      serverError(res, "Simulation failed.", err);
    }
  }
});

// ---------------------------------------------------------------------------
// POST /api/simulate/preset/:id — run simulation directly for a preset ID
// ---------------------------------------------------------------------------
router.post("/preset/:id", (req, res) => {
  const preset = PRESETS[req.params.id];
  if (!preset) {
    res.status(404).json({ error: `No preset found with id "${req.params.id}"` });
    return;
  }

  try {
    const run = simulateRocket(preset, simOptions);
    const stored = saveSimulationRun(run);
    res.json({ runId: stored.runId, createdAt: stored.createdAt, ...run });
  } catch (err) {
    serverError(res, "Preset simulation failed.", err);
  }
});

// ---------------------------------------------------------------------------
// POST /api/simulate/compare — compare multiple rocket configs or preset IDs
// ---------------------------------------------------------------------------
router.post("/compare", (req, res) => {
  const { configs, presetIds } = req.body as { configs?: RocketConfig[]; presetIds?: string[] };

  const targets: RocketConfig[] = [];

  if (Array.isArray(presetIds)) {
    for (const id of presetIds) {
      if (PRESETS[id]) targets.push(PRESETS[id]);
    }
  }

  if (Array.isArray(configs)) {
    for (const config of configs) {
      if (validateRocketConfig(config).length === 0) targets.push(config);
    }
  }

  if (targets.length === 0) {
    res.status(400).json({
      error: "No valid rocket configurations or preset IDs provided for comparison.",
    });
    return;
  }

  try {
    const comparisons = targets.map((config) => {
      const run = simulateRocket(config, simOptions);
      const lastEvent = run.events[run.events.length - 1];
      return {
        id: config.id,
        name: config.name,
        payloadMassKg: config.payloadMassKg,
        stagesCount: config.stages.length,
        outcome: run.outcome,
        maxAltitudeM: run.maxAltitudeM,
        maxVelocityMs: run.maxVelocityMs,
        totalDeltaVMs: run.totalDeltaVMs,
        flightDurationS: lastEvent ? lastEvent.time : 0,
      };
    });
    res.json({ comparisons });
  } catch (err) {
    serverError(res, "Comparison failed.", err);
  }
});

export default router;
