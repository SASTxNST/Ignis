import { GuidanceState } from "../types";

import { GuidanceVector } from "../types";

import { MissionProfile } from "../mission";

import { buildPEGTarget } from "./pegTarget";

import { estimatePEGState } from "./pegMath";

import { Vector2 } from "../../types";

import { ramp } from "../smoothing";

function normalize(

    v: Vector2

): Vector2 {

    const mag = Math.hypot(

        v.x,

        v.y

    );

    if (mag < 1e-8) {

        return {

            x: 0,

            y: 1

        };

    }

    return {

        x: v.x / mag,

        y: v.y / mag

    };

}

export function pegGuidance(

    state: GuidanceState,

    mission: MissionProfile

): GuidanceVector {

    const target =

        buildPEGTarget(

            mission

        );

    const peg =

        estimatePEGState(

            state,

            target.targetVelocity,

            target.targetRadius

        );

    const velocityDirection =

        normalize(

            state.velocity

        );

    // PEG authority ramps in as the vehicle approaches orbital insertion.
    //
    // These three gates were originally hard `if` assignments (0.3 / 0.6 / 1.0)
    // that overrode one another. That made the ODE right-hand side
    // discontinuous in the state and broke the adaptive RK45 solver outright —
    // *every* preset failed with "Maximum number of iterations reached" the
    // moment it crossed 80 km. See ./smoothing.ts for why.
    //
    // They are now additive smoothstep ramps. The gates are physically nested
    // (remainingDeltaV < 100 implies velocityError < 300 implies high
    // altitude), so summing them reproduces the original 0.3 / 0.6 / 1.0
    // plateaus exactly while keeping the vector field continuous.
    const altitudeAuthority = 0.3 * ramp(state.altitude, 78_000, 82_000);

    const velocityAuthority =
        0.3 * ramp(Math.abs(peg.velocityError), 500, 300);

    const terminalAuthority = 0.4 * ramp(peg.remainingDeltaV, 200, 100);

    const weight = Math.min(
        1,
        altitudeAuthority + velocityAuthority + terminalAuthority
    );

    return {

        direction:

            velocityDirection,

        weight

    };

}