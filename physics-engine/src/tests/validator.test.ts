// ============================================================
// Config validation limits.
//
// validateRocket originally checked only finiteness and sign, so a config
// with 1e300 kg masses, 100k-point curves or 1000 stages validated cleanly
// and went straight to the ODE solver. Simulations run synchronously on the
// backend request thread, which made that a cheap way to pin the server.
// ============================================================

import test from "node:test";
import assert from "node:assert/strict";

import { PRESETS, validateRocket } from "../index";
import type { RocketConfig } from "../index";

function clone(): RocketConfig {
  return JSON.parse(JSON.stringify(PRESETS["vikram-1"])) as RocketConfig;
}

test("every built-in preset passes validation", () => {
  for (const [id, config] of Object.entries(PRESETS)) {
    const result = validateRocket(config);
    assert.equal(
      result.valid,
      true,
      `preset ${id} failed validation: ${JSON.stringify(result.errors)}`,
    );
  }
});

test("a non-object config is rejected without throwing", () => {
  for (const bad of [null, undefined, 42, "rocket", []]) {
    const result = validateRocket(bad);
    assert.equal(result.valid, false, `expected ${JSON.stringify(bad)} to be rejected`);
    assert.ok(result.errors.length > 0, "rejection must carry at least one error");
  }
});

const abusiveCases: Array<{ name: string; mutate: (c: RocketConfig) => void }> = [
  {
    name: "absurd payload mass",
    mutate: (c) => {
      c.payloadMassKg = 1e300;
    },
  },
  {
    name: "absurd stage dry mass",
    mutate: (c) => {
      c.stages[0].dryMassKg = 1e300;
    },
  },
  {
    name: "absurd propellant mass",
    mutate: (c) => {
      c.stages[0].propellantMassKg = 1e300;
    },
  },
  {
    name: "too many stages",
    mutate: (c) => {
      c.stages = Array.from({ length: 1000 }, () => JSON.parse(JSON.stringify(c.stages[0])));
    },
  },
  {
    name: "oversized thrust curve",
    mutate: (c) => {
      c.stages[0].thrustCurve = Array.from({ length: 100_000 }, (_, i) => ({
        time: i * 0.001,
        thrust: 1000,
      }));
    },
  },
  {
    name: "oversized drag curve",
    mutate: (c) => {
      c.dragCoefficientCurve = Array.from({ length: 100_000 }, (_, i) => ({
        mach: i * 0.0001,
        cd: 0.3,
      }));
    },
  },
  {
    name: "absurd thrust magnitude",
    mutate: (c) => {
      c.stages[0].thrustCurve = [
        { time: 0, thrust: 0 },
        { time: 1, thrust: 1e300 },
        { time: c.stages[0].burnTime, thrust: 0 },
      ];
    },
  },
  {
    name: "absurd reference area",
    mutate: (c) => {
      c.referenceAreaM2 = 1e12;
    },
  },
  {
    name: "absurd burn time",
    mutate: (c) => {
      c.stages[0].burnTime = 1e9;
    },
  },
];

for (const { name, mutate } of abusiveCases) {
  test(`rejects ${name}`, () => {
    const config = clone();
    mutate(config);

    const result = validateRocket(config);
    assert.equal(result.valid, false, `${name} was accepted — it can reach the solver`);
  });
}
