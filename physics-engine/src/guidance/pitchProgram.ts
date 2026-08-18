import { GuidanceState } from "./types";
import { Vector2 } from "../types";
import { smoothstep5 } from "./smoothing";

function degToRad(deg: number): number {
    return deg * Math.PI / 180;
}

/**
 * Fallback profile used when a config carries no gravity-turn parameters:
 * hold vertical for 10 s, then ramp 90 deg -> 45 deg by T+120 s. This is the
 * behaviour the engine had before the turn was configurable, kept so callers
 * that build a bare GuidanceState still get a sane trajectory.
 */
function legacyPitchDeg(time: number): number {
    if (time < 10) return 90;
    if (time < 120) return 90 - 45 * ((time - 10) / 110);
    return 45;
}

/**
 * Nominal vertical climb speed (m/s) used to convert the configured pitch-over
 * rate from deg/s into deg/m.
 *
 * The pitch program runs inside the ODE right-hand side, which the adaptive
 * solver evaluates at arbitrary and re-visited times, so it must be a pure
 * function of the state — it cannot remember when the turn started and
 * integrate a rate against a stopwatch. Parameterising the turn by altitude
 * instead keeps it stateless and continuous; this reference speed is what
 * makes the configured deg/s meaningful in that form.
 */
const TURN_REFERENCE_CLIMB_SPEED_MS = 2500;

/**
 * Attitude the pitch program settles at, in degrees from the horizon.
 *
 * The pitch program does not fly the vehicle all the way to horizontal. It
 * establishes the initial pitch-over and then hands off: guidanceComputer
 * blends its output with velocity-following, weighting velocity more heavily
 * with altitude, and that blend completes the turn. Commanding 0 deg here
 * instead removes vertical support while the pitch term still dominates the
 * blend, which drops the vehicle back into the ground.
 */
const TERMINAL_PITCH_DEG = 45;

/**
 * Commanded thrust direction during ascent.
 *
 * Below `gravityTurnStartAltitudeM` the vehicle holds its launch attitude
 * (`launchAngleDeg` from vertical, 0 = straight up). Above it, the command
 * pitches smoothly toward the horizon at a rate set by `gravityTurnRateDegS`.
 * The blend to velocity-following in guidance.ts then completes the turn.
 *
 * The ramp is a C2 smoothstep rather than a hard switch: a discontinuity here
 * would break the adaptive integrator (see ./smoothing.ts).
 */
export function pitchProgram(state: GuidanceState): Vector2 {
    const {
        launchAngleDeg,
        gravityTurnStartAltitudeM,
        gravityTurnRateDegS,
    } = state;

    let pitchDeg: number;

    const configured =
        launchAngleDeg !== undefined &&
        gravityTurnStartAltitudeM !== undefined &&
        gravityTurnRateDegS !== undefined &&
        gravityTurnRateDegS > 0;

    if (!configured) {
        pitchDeg = legacyPitchDeg(state.time);
    } else {
        // Pitch measured from the horizon: 90 deg is straight up.
        const initialPitchDeg = 90 - (launchAngleDeg as number);

        const totalTurnDeg = Math.max(0, initialPitchDeg - TERMINAL_PITCH_DEG);

        // Altitude scale over which the turn plays out, derived from the
        // configured rate: a faster pitch-over completes in less altitude.
        const turnScaleM =
            (TURN_REFERENCE_CLIMB_SPEED_MS * totalTurnDeg) /
            (gravityTurnRateDegS as number);

        const progress = smoothstep5(
            (state.altitude - (gravityTurnStartAltitudeM as number)) / Math.max(1, turnScaleM),
        );

        pitchDeg = initialPitchDeg - totalTurnDeg * progress;
    }

    const theta = degToRad(pitchDeg);

    return {
        x: Math.cos(theta),
        y: Math.sin(theta),
    };
}
