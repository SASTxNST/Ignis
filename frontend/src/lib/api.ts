import { RocketConfig, SimulationRun } from "@ignis/physics-engine";

const BASE = "/api";


interface BackendErrorBody {
  error?: string;
  // The backend uses this one key for two different shapes: a plain string on
  // 5xx, but a ConfigValidationError[] (`{field, message}` objects) on 400.
  // Typed as `unknown` because this is a trust boundary — see formatDetails.
  details?: unknown;
}

/**
 * Collapses whatever the backend put in `details` into a displayable string.
 *
 * This must never return a non-string. Rendering the raw value was a crash:
 * React throws "Objects are not valid as a React child" on the 400 path, and
 * with no error boundary that unmounts the whole app to a blank page. Typing
 * `0` into a mass field was enough to trigger it.
 */
function formatDetails(details: unknown): string | undefined {
  if (details == null) return undefined;
  if (typeof details === "string") return details;

  if (Array.isArray(details)) {
    const parts = details.map((entry) => {
      if (entry && typeof entry === "object") {
        const { field, message } = entry as { field?: unknown; message?: unknown };
        if (typeof message === "string") {
          return typeof field === "string" && field.length > 0 ? `${field}: ${message}` : message;
        }
      }
      return String(entry);
    });
    return parts.length > 0 ? parts.join(" · ") : undefined;
  }

  return String(details);
}


export class ApiError extends Error {
  kind: "network" | "http";
  status?: number;
  details?: string;

  constructor(message: string, kind: "network" | "http", status?: number, details?: string) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
    this.details = details;
  }
}


async function toApiError(res: Response): Promise<ApiError> {
  let body: BackendErrorBody | null = null;
  try {
    body = await res.json();
  } catch {
    // Non-JSON error response (proxy error, HTML error page). Fall back to
    // the status code below.
  }
  return new ApiError(
    body?.error ?? `Request failed with status ${res.status}`,
    "http",
    res.status,
    formatDetails(body?.details)
  );
}


async function request(path: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, init);
  } catch (err) {
    throw new ApiError("Failed to reach the simulation server", "network", undefined, (err as Error).message);
  }
  if (!res.ok) {
    throw await toApiError(res);
  }
  return res;
}

export async function fetchPresets(): Promise<RocketConfig[]> {
  const res = await request("/presets");
  return res.json();
}

export async function runSimulation(config: RocketConfig): Promise<SimulationRun> {
  const res = await request("/simulate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config),
  });
  return res.json();
}

export interface FriendlyError {
  headline: string;
  detail?: string;
}


export function describeApiError(err: unknown): FriendlyError {
  if (err instanceof ApiError) {
    if (err.kind === "network") {
      return { headline: "Cannot connect to simulation server." };
    }
    if (err.status && err.status >= 400 && err.status < 500) {
      return { headline: "Invalid rocket configuration.", detail: err.details ?? err.message };
    }
    return { headline: "Simulation failed.", detail: err.details ?? err.message };
  }
  return { headline: "Something went wrong.", detail: err instanceof Error ? err.message : undefined };
}
