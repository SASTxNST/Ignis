/**
 * Shared smoothing helpers for the guidance computer.
 *
 * Guidance runs inside the ODE right-hand side, so anything it computes must
 * be a *continuous* function of the state vector. A hard `if (altitude > X)`
 * switch makes the derivative discontinuous, which an adaptive solver cannot
 * integrate across: the RK45 embedded error estimate at the jump does not
 * shrink as the step size shrinks, so the step-size controller chatters until
 * it hits `maxIter` and throws. Every threshold in guidance must therefore be
 * expressed as a ramp, not a step.
 */

/**
 * Quintic smoothstep (C2-continuous): 0 for x <= 0, 1 for x >= 1, with zero
 * first and second derivatives at both ends.
 */
export function smoothstep5(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Smoothstep ramp over an explicit input range, saturating outside it.
 * `ramp(v, a, b)` is 0 at v <= a and 1 at v >= b. `b` may be less than `a`
 * to ramp *downwards* as the input rises.
 */
export function ramp(value: number, from: number, to: number): number {
  if (from === to) return value >= to ? 1 : 0;
  return smoothstep5((value - from) / (to - from));
}
