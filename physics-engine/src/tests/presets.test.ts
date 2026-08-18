// ============================================================
// Preset regression suite.
//
// Every built-in vehicle must simulate end to end and produce a physically
// plausible trajectory. This is the gate that would have caught the guidance
// discontinuity that made simulateRocket() throw for ALL FIVE presets: the
// hard `if (altitude > 80000)` steps in guidance/peg/peg.ts made the ODE
// right-hand side discontinuous, so the adaptive RK45 step controller
// chattered until it hit maxIter and mathjs threw.
//
// Run with:  npm test --workspace=@ignis/physics-engine
// ============================================================

import test from "node:test";
import assert from "node:assert/strict";

import { PRESETS, simulateRocket, validateTrajectory, theoreticalDeltaV } from "../index";
// Not part of the public API — imported directly to guard the internal
// invariant that broke the solver.
import { guidanceComputer } from "../guidance/guidance";

const presetIds = Object.keys(PRESETS);

test("PRESETS is non-empty", () => {
  assert.ok(presetIds.length > 0, "expected at least one built-in preset");
});

for (const id of presetIds) {
  const config = PRESETS[id];

  test(`${id} — simulateRocket() completes without throwing`, () => {
    // The regression itself: this threw "Maximum number of iterations
    // reached" for every preset before the PEG weight schedule was smoothed.
    const run = simulateRocket(config);

    assert.ok(run.telemetry.length > 1, "expected more than one telemetry frame");
    assert.ok(Number.isFinite(run.apogeeAltitudeM), "apogee must be finite");
    assert.ok(run.apogeeAltitudeM > 0, "apogee must be above the pad");
    assert.ok(["orbit", "suborbital", "failure"].includes(run.outcome), `unexpected outcome ${run.outcome}`);
  });

  test(`${id} — telemetry contains no NaN or Infinity`, () => {
    const run = simulateRocket(config);

    for (const frame of run.telemetry) {
      assert.ok(Number.isFinite(frame.time), "time must be finite");
      assert.ok(Number.isFinite(frame.position.x) && Number.isFinite(frame.position.y), "position must be finite");
      assert.ok(Number.isFinite(frame.velocity.x) && Number.isFinite(frame.velocity.y), "velocity must be finite");
      // Altitude is position.y — RocketState has no separate altitude field.
      assert.ok(Number.isFinite(frame.mass) && frame.mass > 0, "mass must stay finite and positive");
      assert.ok(Number.isFinite(frame.dynamicPressure), "dynamic pressure must be finite");
      assert.ok(Number.isFinite(frame.machNumber), "Mach number must be finite");
    }
  });

  test(`${id} — trajectory is physically plausible`, () => {
    const run = simulateRocket(config);
    const report = validateTrajectory(run);

    const failed = report.checks.filter((c) => !c.pass).map((c) => `${c.name}: ${c.detail}`);
    assert.equal(report.pass, true, `plausibility checks failed:\n  ${failed.join("\n  ")}`);
  });

  test(`${id} — simulation is deterministic`, () => {
    const a = simulateRocket(config);
    const b = simulateRocket(config);

    assert.equal(a.telemetry.length, b.telemetry.length, "frame count must be reproducible");
    assert.equal(a.apogeeAltitudeM, b.apogeeAltitudeM, "apogee must be reproducible");
    assert.equal(a.outcome, b.outcome, "outcome must be reproducible");
  });

  test(`${id} — events are in chronological order`, () => {
    const run = simulateRocket(config);
    const times = run.events.map((e) => e.time);

    for (let i = 1; i < times.length; i++) {
      assert.ok(
        times[i] >= times[i - 1],
        `event ${run.events[i].type}@${times[i]} precedes ${run.events[i - 1].type}@${times[i - 1]}`,
      );
    }
  });

  test(`${id} — max-Q is recorded during ascent, not re-entry`, () => {
    const run = simulateRocket(config);
    const maxq = run.events.find((e) => e.type === "maxq");

    if (maxq) {
      assert.ok(
        maxq.time <= run.apogeeTime,
        `max-Q at T+${maxq.time.toFixed(0)}s is after apogee at T+${run.apogeeTime.toFixed(0)}s — ` +
          `that is the re-entry peak, not the ascent peak`,
      );
    }
  });

  test(`${id} — vehicle does not fly through the ground`, () => {
    const run = simulateRocket(config);
    const apogee = run.apogeeAltitudeM;

    assert.ok(apogee > 0, `apogee must be above the pad, got ${apogee}`);

    // The final sample may sit just below zero: the coast loop terminates one
    // step past the y=0 crossing, which is the documented landing overshoot.
    // Anything deep below ground means impact detection missed entirely.
    const deepest = Math.min(...run.telemetry.map((f) => f.position.y));
    assert.ok(
      deepest > -0.05 * apogee - 10_000,
      `telemetry reaches ${(deepest / 1000).toFixed(1)} km — the vehicle passed through the ground`,
    );
  });

  test(`${id} — an orbital outcome reports no ground impact`, () => {
    const run = simulateRocket(config);

    if (run.outcome === "orbit") {
      assert.equal(
        run.events.some((e) => e.type === "impact"),
        false,
        "an orbital trajectory must not emit an impact event",
      );
    }
  });

  test(`${id} — achieved delta-V does not exceed the Tsiolkovsky budget`, () => {
    const run = simulateRocket(config);
    const ideal = theoreticalDeltaV(config);

    // The ideal budget ignores gravity and drag losses, so a real flight can
    // never beat it. Exceeding it means mass or thrust bookkeeping is wrong.
    assert.ok(ideal > 0, "theoretical delta-V must be positive");
    assert.ok(
      run.totalDeltaVMs <= ideal * 1.001,
      `achieved ${run.totalDeltaVMs.toFixed(1)} m/s exceeds ideal ${ideal.toFixed(1)} m/s`,
    );
  });
}

test("a wall-clock budget aborts an over-long simulation", () => {
  // simulateRocket is synchronous, so callers cannot time it out from outside
  // — the budget has to be enforced from within, at loop boundaries.
  assert.throws(
    () => simulateRocket(PRESETS["vikram-1"], { wallClockBudgetMs: 1 }),
    /wall-clock budget/,
    "a 1 ms budget must abort the run",
  );
});

test("a zero budget disables the limiter", () => {
  const run = simulateRocket(PRESETS["vikram-1"], { wallClockBudgetMs: 0 });
  assert.ok(run.telemetry.length > 1, "run should complete with the limiter off");
});

test("the default budget does not interfere with normal runs", () => {
  for (const id of presetIds) {
    assert.doesNotThrow(
      () => simulateRocket(PRESETS[id]),
      `${id} must complete inside the default wall-clock budget`,
    );
  }
});

test("guidance is continuous across the PEG authority band", () => {
  // Direct guard on the root cause. The PEG weight ramps in around 80 km; a
  // step function there is what broke the solver. Sample the commanded thrust
  // direction densely across the band and assert no sudden jump.
  //
  let previous: { x: number; y: number } | null = null;
  let maxJumpDeg = 0;

  for (let alt = 70_000; alt <= 90_000; alt += 25) {
    const dir = guidanceComputer({
      time: 200,
      position: { x: 0, y: alt },
      altitude: alt,
      velocity: { x: 2000, y: 3000 },
      mass: 5000,
      stageIndex: 1,
    });

    if (previous) {
      const dot = Math.max(-1, Math.min(1, previous.x * dir.x + previous.y * dir.y));
      maxJumpDeg = Math.max(maxJumpDeg, (Math.acos(dot) * 180) / Math.PI);
    }
    previous = dir;
  }

  assert.ok(
    maxJumpDeg < 0.05,
    `guidance direction jumps ${maxJumpDeg.toFixed(4)}° between adjacent 25 m altitude samples — ` +
      `a discontinuity here breaks the adaptive integrator`,
  );
});
