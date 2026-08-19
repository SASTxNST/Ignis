import { useEffect, useRef } from "react";
import * as THREE from "three";
import { RocketState } from "@ignis/physics-engine";

interface RocketSceneProps {
  telemetry: RocketState[];
  frameIndex: number;
}

// ---------------------------------------------------------------------------
// Scale
// ---------------------------------------------------------------------------
// One world unit = one kilometre, and Earth is a real 6371-unit sphere with its
// surface at the origin, so the horizon curves on its own. Flights reach
// ~2500 km, so a logarithmic depth buffer is needed to hold that range.
const M_TO_UNITS = 1 / 1000;
const EARTH_RADIUS = 6371;

// ---------------------------------------------------------------------------
// Palette — instrument / blueprint, not illustration.
// ---------------------------------------------------------------------------
const C_VOID = 0x05060a; // background
const C_EARTH_FILL = 0x070b14; // occluder so stars don't bleed through Earth
const C_GRID = 0x18306b; // wireframe lat/long
const C_LINE = 0x2f4dff; // primary blue
const C_HULL = 0xdfe6f2; // vehicle outline
const C_TRAIL = 0x3b5bff;
const C_LIVE = 0xc3f53c; // lime accent, used only for the live marker
const C_PLUME = 0x8fa8ff;

/** Mutable state shared with the render loop, outside React's cycle. */
interface FrameRef {
  telemetry: RocketState[];
  frameIndex: number;
  maxThrust: number;
  /** performance.now() when frameIndex last changed — drives interpolation. */
  changedAt: number;
  /** Measured ms between index changes, for sub-frame interpolation. */
  intervalMs: number;
}

type Disposable = { dispose: () => void };

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * Vehicle drawn as an outline rather than a shaded model.
 *
 * A dark fill mesh occludes the trail passing behind the hull, with the edge
 * lines drawn over it — the blueprint read, and it stays legible at any zoom
 * because line width is scale-independent.
 */
function buildVehicle(track: Disposable[]): THREE.Group {
  const group = new THREE.Group();

  const fillMat = new THREE.MeshBasicMaterial({ color: C_EARTH_FILL });
  const edgeMat = new THREE.LineBasicMaterial({
    color: C_HULL,
    transparent: true,
    opacity: 0.95,
  });
  track.push(fillMat, edgeMat);

  const parts: Array<[THREE.BufferGeometry, number]> = [
    [new THREE.CylinderGeometry(0.055, 0.058, 0.62, 16), 0.31],
    [new THREE.CylinderGeometry(0.062, 0.062, 0.05, 16), 0.2],
    [new THREE.ConeGeometry(0.055, 0.22, 16), 0.73],
  ];

  for (const [geo, y] of parts) {
    const fill = new THREE.Mesh(geo, fillMat);
    fill.position.y = y;
    group.add(fill);

    const edges = new THREE.EdgesGeometry(geo, 25);
    const line = new THREE.LineSegments(edges, edgeMat);
    line.position.y = y;
    group.add(line);

    track.push(geo, edges);
  }

  // Fins
  const finGeo = new THREE.BoxGeometry(0.008, 0.13, 0.07);
  const finEdges = new THREE.EdgesGeometry(finGeo);
  track.push(finGeo, finEdges);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2;
    const fin = new THREE.LineSegments(finEdges, edgeMat);
    fin.position.set(Math.cos(a) * 0.05, 0.065, Math.sin(a) * 0.05);
    fin.rotation.y = -a;
    group.add(fin);
  }

  return group;
}

/**
 * Exhaust as a narrow additive taper. Intensity tracks thrustMagnitude, so it
 * cuts out on staging and coast; deliberately pale blue-white rather than a
 * saturated flame.
 */
function buildPlume(track: Disposable[]): THREE.Mesh {
  const geo = new THREE.ConeGeometry(0.03, 0.5, 16, 1, true);
  const mat = new THREE.MeshBasicMaterial({
    color: C_PLUME,
    transparent: true,
    opacity: 0.5,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  track.push(geo, mat);
  const plume = new THREE.Mesh(geo, mat);
  plume.rotation.x = Math.PI;
  plume.position.y = -0.25;
  return plume;
}

function buildStars(track: Disposable[]): THREE.Points {
  const count = 2200;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    const r = 40000;
    positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = r * Math.cos(phi);
    positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.PointsMaterial({
    color: 0xffffff,
    size: 90,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
  });
  track.push(geo, mat);
  return new THREE.Points(geo, mat);
}

export default function RocketScene({ telemetry, frameIndex }: RocketSceneProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<FrameRef>({
    telemetry: [],
    frameIndex: 0,
    maxThrust: 1,
    changedAt: 0,
    intervalMs: 1000 / 30,
  });
  const trailRef = useRef<{ line: THREE.Line; built: number } | null>(null);

  // ── Scene setup: runs once ────────────────────────────────────────────
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    // Every GPU allocation is tracked and released on unmount. renderer
    // .dispose() does not free geometries or materials, and StrictMode mounts
    // this twice in dev, so anything missed orphans a scene + WebGL context.
    const disposables: Disposable[] = [];

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(C_VOID);
    scene.fog = null;

    const width = Math.max(1, mount.clientWidth);
    const height = Math.max(1, mount.clientHeight);

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.01, 200000);
    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      logarithmicDepthBuffer: true,
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    mount.appendChild(renderer.domElement);

    scene.add(buildStars(disposables));

    // --- Earth: dark occluding sphere + lat/long wireframe over it ---
    const earthGeo = new THREE.SphereGeometry(EARTH_RADIUS, 96, 48);
    const earthMat = new THREE.MeshBasicMaterial({ color: C_EARTH_FILL });
    const earth = new THREE.Mesh(earthGeo, earthMat);
    earth.position.y = -EARTH_RADIUS;
    scene.add(earth);
    disposables.push(earthGeo, earthMat);

    const gridGeo = new THREE.SphereGeometry(EARTH_RADIUS + 0.4, 48, 24);
    const wire = new THREE.WireframeGeometry(gridGeo);
    const wireMat = new THREE.LineBasicMaterial({
      color: C_GRID,
      transparent: true,
      opacity: 0.5,
    });
    const globe = new THREE.LineSegments(wire, wireMat);
    globe.position.y = -EARTH_RADIUS;
    scene.add(globe);
    disposables.push(gridGeo, wire, wireMat);

    // Atmospheric limb — a thin bright edge, visible from altitude.
    const limbGeo = new THREE.SphereGeometry(EARTH_RADIUS + 70, 96, 48);
    const limbMat = new THREE.MeshBasicMaterial({
      color: C_LINE,
      transparent: true,
      opacity: 0.09,
      side: THREE.BackSide,
      depthWrite: false,
    });
    const limb = new THREE.Mesh(limbGeo, limbMat);
    limb.position.y = -EARTH_RADIUS;
    scene.add(limb);
    disposables.push(limbGeo, limbMat);

    // Blueprint pad grid, for scale in the first seconds.
    const pad = new THREE.PolarGridHelper(2.2, 8, 6, 64, C_GRID, C_GRID);
    (pad.material as THREE.Material).transparent = true;
    (pad.material as THREE.Material).opacity = 0.35;
    scene.add(pad);
    disposables.push(pad.geometry, pad.material as unknown as Disposable);

    const vehicle = buildVehicle(disposables);
    scene.add(vehicle);

    const plume = buildPlume(disposables);
    vehicle.add(plume);

    // Live position marker — the one lime accent, keeps the vehicle findable
    // when the camera is thousands of km out.
    const markGeo = new THREE.RingGeometry(0.9, 1.0, 48);
    const markMat = new THREE.MeshBasicMaterial({
      color: C_LIVE,
      transparent: true,
      opacity: 0.75,
      side: THREE.DoubleSide,
      depthWrite: false,
      depthTest: false,
    });
    const marker = new THREE.Mesh(markGeo, markMat);
    marker.renderOrder = 10;
    scene.add(marker);
    disposables.push(markGeo, markMat);

    // --- Trail ---
    const trailGeo = new THREE.BufferGeometry();
    const trailMat = new THREE.LineBasicMaterial({
      color: C_TRAIL,
      transparent: true,
      opacity: 0.9,
    });
    const trailLine = new THREE.Line(trailGeo, trailMat);
    trailLine.frustumCulled = false;
    scene.add(trailLine);
    disposables.push(trailGeo, trailMat);
    trailRef.current = { line: trailLine, built: -1 };

    // --- Camera ---
    const camPos = new THREE.Vector3(1.2, 0.8, 2.0);
    const camTarget = new THREE.Vector3(0, 0.2, 0);
    const desired = new THREE.Vector3();
    const targetNow = new THREE.Vector3();
    const rocketPos = new THREE.Vector3();
    camera.position.copy(camPos);

    let rafId = 0;
    const clock = new THREE.Clock();

    const renderLoop = () => {
      rafId = requestAnimationFrame(renderLoop);
      const dt = Math.min(0.05, clock.getDelta());

      const { telemetry: tel, frameIndex: idx, maxThrust, changedAt, intervalMs } =
        frameRef.current;

      if (tel.length > 0) {
        // Interpolate between telemetry samples.
        //
        // Playback advances frameIndex at ~30 Hz while we render at 60+, so
        // reading the sample directly made the vehicle step between discrete
        // positions while the camera eased behind it — which is what read as
        // lag. Advancing a sub-frame fraction gives continuous motion.
        const i0 = clamp(idx, 0, tel.length - 1);
        const i1 = Math.min(i0 + 1, tel.length - 1);
        const alpha = clamp((performance.now() - changedAt) / intervalMs, 0, 1);

        const a = tel[i0];
        const b = tel[i1];
        const px = (a.position.x + (b.position.x - a.position.x) * alpha) * M_TO_UNITS;
        const py = (a.position.y + (b.position.y - a.position.y) * alpha) * M_TO_UNITS;
        rocketPos.set(px, py, 0);
        vehicle.position.copy(rocketPos);

        const vx = a.velocity.x + (b.velocity.x - a.velocity.x) * alpha;
        const vy = a.velocity.y + (b.velocity.y - a.velocity.y) * alpha;
        if (Math.hypot(vx, vy) > 1) {
          // Model points +Y; atan2(vx, vy) is the angle off vertical.
          const want = -Math.atan2(vx, vy);
          // Shortest-arc ease so attitude never snaps.
          let d = want - vehicle.rotation.z;
          while (d > Math.PI) d -= Math.PI * 2;
          while (d < -Math.PI) d += Math.PI * 2;
          vehicle.rotation.z += d * (1 - Math.exp(-9 * dt));
        }

        const altKm = py;

        // Camera distance follows altitude; vehicle scales with distance so it
        // holds a constant apparent size instead of shrinking to a pixel.
        const distance = clamp(2.6 + altKm * 0.55, 2.6, 2600);
        vehicle.scale.setScalar(distance * 0.075);
        marker.scale.setScalar(distance * 0.02);
        marker.position.copy(rocketPos);
        marker.quaternion.copy(camera.quaternion);
        markMat.opacity = clamp(altKm / 40, 0, 1) * 0.7;

        // Fixed three-quarter view. The previous slow orbit added a constant
        // swim that made tracking feel unsteady; holding the angle reads as an
        // instrument, and the altitude change supplies all the motion needed.
        desired.set(
          rocketPos.x + distance * 0.42,
          rocketPos.y + distance * 0.26,
          distance * 0.78,
        );
        targetNow.copy(rocketPos);

        // Tight follow so the vehicle stays locked to frame centre; the
        // smoothing is only enough to take the edge off staging transients.
        camPos.lerp(desired, 1 - Math.exp(-7 * dt));
        camTarget.lerp(targetNow, 1 - Math.exp(-11 * dt));
        camera.position.copy(camPos);
        camera.lookAt(camTarget);

        // Plume tracks real thrust.
        const thrust = a.thrustMagnitude + (b.thrustMagnitude - a.thrustMagnitude) * alpha;
        const burn = maxThrust > 0 ? clamp(thrust / maxThrust, 0, 1) : 0;
        plume.visible = burn > 0.01;
        if (plume.visible) {
          const vac = clamp(altKm / 80, 0, 1);
          const flick = 0.94 + Math.sin(performance.now() * 0.05) * 0.06;
          plume.scale.set(1 + vac * 1.1, burn * flick * (1 + vac * 0.5), 1 + vac * 1.1);
          (plume.material as THREE.MeshBasicMaterial).opacity = 0.25 + burn * 0.4;
        }
      }

      renderer.render(scene, camera);
    };
    renderLoop();

    const handleResize = () => {
      const w = Math.max(1, mount.clientWidth);
      const h = Math.max(1, mount.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener("resize", handleResize);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", handleResize);
      for (const d of disposables) d.dispose();
      const trail = trailRef.current;
      if (trail) trail.line.geometry.dispose();
      trailRef.current = null;
      renderer.dispose();
      renderer.forceContextLoss();
      if (renderer.domElement.parentNode === mount) {
        mount.removeChild(renderer.domElement);
      }
    };
  }, []);

  // ── Feed telemetry to the loop; rebuild the trail buffer per run ──────
  useEffect(() => {
    const prev = frameRef.current;
    const now = performance.now();

    // Measure the real cadence of index changes so interpolation matches
    // playback speed rather than assuming a fixed 30 Hz.
    const measured = now - prev.changedAt;
    const intervalMs =
      prev.frameIndex !== frameIndex && measured > 8 && measured < 400
        ? measured
        : prev.intervalMs;

    let maxThrust = 1;
    for (const f of telemetry) {
      if (f.thrustMagnitude > maxThrust) maxThrust = f.thrustMagnitude;
    }

    frameRef.current = { telemetry, frameIndex, maxThrust, changedAt: now, intervalMs };

    const trail = trailRef.current;
    if (!trail) return;

    if (trail.built !== telemetry.length) {
      const positions = new Float32Array(Math.max(1, telemetry.length) * 3);
      for (let i = 0; i < telemetry.length; i++) {
        positions[i * 3] = telemetry[i].position.x * M_TO_UNITS;
        positions[i * 3 + 1] = telemetry[i].position.y * M_TO_UNITS;
        positions[i * 3 + 2] = 0;
      }
      trail.line.geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      trail.built = telemetry.length;
    }

    // Scrubbing is a draw-range change, so it is correct in both directions.
    trail.line.geometry.setDrawRange(0, clamp(frameIndex + 1, 0, telemetry.length));
  }, [telemetry, frameIndex]);

  return <div ref={mountRef} style={{ width: "100%", height: "100%" }} />;
}
