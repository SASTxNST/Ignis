import { Vector2 } from "../types";

export interface GuidanceState {
    time: number;

    position: Vector2;

    altitude: number;

    velocity: Vector2;

    mass: number;

    stageIndex: number;

    /**
     * Ascent-shaping parameters from RocketConfig. Optional so existing
     * callers and tests can omit them; pitchProgram falls back to its
     * historical hardcoded profile when they are absent.
     */

    /** Launch angle from vertical (deg); 0 = straight up. */
    launchAngleDeg?: number;

    /** Altitude at which pitch-over begins (m). */
    gravityTurnStartAltitudeM?: number;

    /** Pitch-over rate (deg/s). */
    gravityTurnRateDegS?: number;
}

export interface GuidanceVector {
    direction: Vector2;

    weight: number;
}

export interface GuidanceCommand {
    thrustDirection: Vector2;
}

export interface PEGMission {

    targetApogeeM: number;

    targetPerigeeM: number;

    targetInclinationDeg: number;

}

export interface OrbitEstimate {

    radius: number;

    velocity: number;

    circularVelocity: number;

    escapeVelocity: number;

    specificEnergy: number;

    remainingDeltaV: number;

}