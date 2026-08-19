# Ignis

Ignis is an interactive rocket launch simulation platform built to let users design, test, and launch virtual rockets through realistic mission scenarios. The platform focuses on propulsion physics, launch dynamics, trajectory control, and mission planning in an engaging digital environment.

Users can experiment with rocket configurations, simulate launches, optimize flight paths, and explore aerospace concepts through hands-on learning and engineering-driven gameplay.

## Getting Started

**Requirements:** Node.js 20+ and npm 9+.

```bash
git clone git@github.com:SASTxNST/Ignis.git
cd Ignis
npm install     # also builds physics-engine (backend/frontend resolve it via dist/)
npm run dev     # backend on :4000, frontend on :3000
```

Then open <http://localhost:3000>, pick a vehicle, and press Launch.

If you prefer two terminals, run `npm run dev:backend` and `npm run dev:frontend`
separately — but run `npm run build:physics` first, and again after any change
to `physics-engine/src`, because the other workspaces import the compiled
`dist/` output rather than the source.

### Repository layout

| Workspace | Purpose |
| --- | --- |
| `physics-engine/` | Pure TypeScript simulation core. No UI, no networking. |
| `backend/` | Express REST API over the engine (`/api/presets`, `/api/simulate`). |
| `frontend/` | React + Three.js mission control UI. |

### Checks

```bash
npm run typecheck        # all three workspaces
npm run lint
npm test --workspace=@ignis/physics-engine   # preset regression suite
npm run validate:physics # accuracy suite vs closed-form references
npm run build            # build everything
```

All of the above run in CI on every pull request.

## Deployment

Ignis deploys as a **single service**: the backend serves both the REST API and
the built React SPA from one origin, so the frontend's relative `/api` base
resolves with no proxy and no CORS configuration.

### Docker (recommended)

```bash
docker build -t ignis .
docker run -p 4000:4000 ignis
```

Then open <http://localhost:4000>.

### Without Docker

```bash
npm ci        # must include devDependencies — see the note below
npm run build
npm start     # NODE_ENV=production, serves API + SPA on :4000
```

> **Do not install with `--omit=dev` before building.** `physics-engine`
> publishes `main: dist/index.js` and compiles it in a `prepare` hook, and npm
> skips `prepare` for production-only installs — the build needs TypeScript, a
> devDependency. Installing without dev dependencies fails at runtime with
> `Cannot find module '@ignis/physics-engine'`. Build first, then prune.

### Configuration

All variables are optional; see `.env.example`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4000` | Port to listen on. |
| `NODE_ENV` | `development` | Set to `production` to deny cross-origin requests by default and stop echoing internal error messages to clients. |
| `CORS_ORIGIN` | unset | Comma-separated origin allowlist. Leave unset for single-service deployment. Only needed if the UI is hosted separately. |
| `FRONTEND_DIST` | `../../frontend/dist` | Absolute path to the built SPA. |
| `SIMULATION_BUDGET_MS` | `15000` | Wall-clock budget per simulation. Exceeding it returns HTTP 503 rather than blocking the server. |

### Known limitations

- **Simulation runs synchronously** on the request thread (~0.3–0.5 s per run).
  Concurrent launches queue behind one another. A worker thread or job queue is
  the next step if this needs to serve real concurrency.
- **Run history is in-memory** — capped at 50 runs, cleared on restart, and not
  shared between instances, so horizontal scaling breaks run retrieval. Needs a
  real datastore before scaling out.
- **No rate limiting.** Input magnitude and size caps are enforced by
  `validateRocket`, but there is no per-client request throttling.

## Core Features

- Rocket launch simulation with realistic mechanics
- Propulsion, thrust, and stage behavior testing
- Flight trajectory and altitude analysis
- Mission planning and launch sequence control
- Sandbox mode for experimentation
- Educational aerospace learning experience
- Interactive dashboards and telemetry data
- Future-ready multiplayer challenges and competitions

## Vision

Ignis aims to make rocket science accessible, exciting, and interactive for students, enthusiasts, developers, and future aerospace innovators.

## Meaning of Ignis

**Ignis** is derived from the Latin word for **fire** — representing ignition, energy, propulsion, and the spark that powers every launch.

## Guidance Architecture

### Pitch Program

A rocket's pitch program (often paired with a roll program) is a pre-programmed flight computer command sequence that tilts a rocket away from a purely vertical liftoff into a curved, horizontal trajectory needed to reach orbital velocity

```text
                Target Orbit
                      │
                      ▼
              Guidance Manager
                      │
      ┌───────────────┼────────────────┐
      │               │                │
      ▼               ▼                ▼
    Pitch & Roll    PEG            Velocity Turn
    Program         Program        Program
      │               │                │
  θ_pitch_cmd         |           θ_velocity_cmd
  φ_roll_cmd          |
      │               │                │
      └───────────────┬────────────────┘
                      ▼
            Guidance Command Mixer
                      │
              Desired Attitude
                      │
                      ▼
          Attitude Controller (PID)
                      │
                      ▼
       Gimbal / RCS / Control Surfaces
                      │
                      ▼
                Physics Engine

```

### Powered Explicit Guidance (PEG)

PEG is a technique for guiding rockets to their target orbits. It's called "Powered Explicit" because it models thrust acceleration (T / m) explicitly and solves for a thrust/steering profile needed to reach the target state.
