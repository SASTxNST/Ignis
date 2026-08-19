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
// One world unit = one kilometre. Earth is then a real 6371-unit sphere whose
// surface sits at the origin, so the horizon curves on its own as the vehicle
// climbs — no faked "space background" needed. Flights here reach ~2500 km, so
// the camera has to cover four orders of magnitude; a logarithmic depth buffer
// keeps the near geometry from z-fighting at that range.
const M_TO_UNITS = 1 / 1000;
const EARTH_RADIUS = 6371;

/** Altitude (km) by which the sky has faded fully to space. */
const SPACE_ALTITUDE = 100;

const SKY_GROUND = new THREE.Color("#6ba3d6");
const SKY_SPACE = new THREE.Color("#04060c");

/** Anything holding a GPU allocation that must be released on unmount. */
type Disposable = { dispose: () => void };

/** Mutable frame state shared with the render loop, outside React's cycle. */
interface FrameRef {
  telemetry: RocketState[];
  frameIndex: number;
  maxThrust: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * Builds the launch vehicle: body, nose cone, interstage band and fins.
 *
 * Modelled one unit tall with its base at the group origin, so the whole thing
 * can be uniformly scaled to hold a constant apparent size as the camera pulls
 * away (see the scale logic in the render loop).
 */
function buildRocket(track: Disposable[]): THREE.Group {
  const rocket = new THREE.Group();

  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0xe8ecf4,
    metalness: 0.35,
    roughness: 0.45,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: 0xff5a36,
    metalness: 0.2,
    roughness: 0.6,
  });
  const darkMat = new THREE.MeshStandardMaterial({
    color: 0x2b3242,
    metalness: 0.5,
    roughness: 0.5,
  });

  const bodyGeo = new THREE.CylinderGeometry(0.055, 0.06, 0.62, 24);
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  body.position.y = 0.31;
  rocket.add(body);

  const bandGeo = new THREE.CylinderGeometry(0.062, 0.062, 0.06, 24);
  const band = new THREE.Mesh(bandGeo, darkMat);
  band.position.y = 0.2;
  rocket.add(band);

  const noseGeo = new THREE.ConeGeometry(0.055, 0.24, 24);
  const nose = new THREE.Mesh(noseGeo, accentMat);
  nose.position.y = 0.74;
  rocket.add(nose);

  const finGeo = new THREE.BoxGeometry(0.012, 0.14, 0.075);
  for (let i = 0; i < 4; i++) {
    const fin = new THREE.Mesh(finGeo, accentMat);
    const a = (i / 4) * Math.PI * 2;
    fin.position.set(Math.cos(a) * 0.055, 0.07, Math.sin(a) * 0.055);
    fin.rotation.y = -a;
    rocket.add(fin);
  }

  track.push(bodyGeo, bandGeo, noseGeo, finGeo, bodyMat, accentMat, darkMat);
  return rocket;
}

/**
 * Engine exhaust: an inverted cone plus an additive glow, both driven by the
 * telemetry's thrustMagnitude so the plume actually reflects the burn and
 * disappears on staging and coast.
 */
function buildExhaust(track: Disposable[]): {
  group: THREE.Group;
  flame: THREE.Mesh;
  glow: THREE.Mesh;
} {
  const group = new THREE.Group();

  const flameGeo = new THREE.ConeGeometry(0.045, 0.42, 20, 1, true);
  const flameMat = new THREE.MeshBasicMaterial({
    color: 0xffb347,
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const flame = new THREE.Mesh(flameGeo, flameMat);
  // Cone points +Y by default; flip it so it trails below the engine bell.
  flame.rotation.x = Math.PI;
  flame.position.y = -0.21;
  group.add(flame);

  const glowGeo = new THREE.SphereGeometry(0.11, 16, 16);
  const glowMat = new THREE.MeshBasicMaterial({
    color: 0xff7a2f,
    transparent: true,
    opacity: 0.35,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const glow = new THREE.Mesh(glowGeo, glowMat);
  glow.position.y = -0.06;
  group.add(glow);

  track.push(flameGeo, flameMat, glowGeo, glowMat);
  return { group, flame, glow };
}

/** Sparse star field, faded in as the sky darkens. */
function buildStars(track: Disposable[]): THREE.Points {
  const count = 1200;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    // Distribute on a large shell around the origin.
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    const r = 30000;
    positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = r * Math.cos(phi);
    positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.PointsMaterial({
    color: 0xffffff,
    size: 120,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  track.push(geo, mat);
  return new THREE.Points(geo, mat);
}

export default function RocketScene({ telemetry, frameIndex }: RocketSceneProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<FrameRef>({ telemetry: [], frameIndex: 0, maxThrust: 1 });
  const trailRef = useRef<{
    line: THREE.Line;
    positions: Float32Array;
    built: number;
  } | null>(null);

  // ── Scene setup: runs once ────────────────────────────────────────────
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    // Everything allocated here is tracked and explicitly disposed on unmount.
    // Geometries and materials are GPU allocations that renderer.dispose()
    // does NOT free — and StrictMode mounts this effect twice in dev, so a
    // leak here orphans a whole scene plus its WebGL context on every load.
    const disposables: Disposable[] = [];

    const scene = new THREE.Scene();
    scene.background = SKY_GROUND.clone();

    const width = Math.max(1, mount.clientWidth);
    const height = Math.max(1, mount.clientHeight);

    const camera = new THREE.PerspectiveCamera(45, width / height, 0.01, 120000);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      logarithmicDepthBuffer: true,
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    mount.appendChild(renderer.domElement);

    // --- Lighting ---
    const ambient = new THREE.AmbientLight(0xffffff, 0.55);
    const sun = new THREE.DirectionalLight(0xfff2e0, 1.5);
    sun.position.set(1, 0.6, 0.8).multiplyScalar(20000);
    const rim = new THREE.DirectionalLight(0x4a7fd4, 0.5);
    rim.position.set(-1, 0.2, -0.6).multiplyScalar(20000);
    scene.add(ambient, sun, rim);

    // --- Earth: real radius, surface at the origin ---
    const earthGeo = new THREE.SphereGeometry(EARTH_RADIUS, 128, 64);
    const earthMat = new THREE.MeshStandardMaterial({
      color: 0x1d3b57,
      roughness: 0.95,
      metalness: 0.0,
    });
    const earth = new THREE.Mesh(earthGeo, earthMat);
    earth.position.y = -EARTH_RADIUS;
    scene.add(earth);
    disposables.push(earthGeo, earthMat);

    // Thin atmospheric shell, visible as a limb glow from high altitude.
    const atmoGeo = new THREE.SphereGeometry(EARTH_RADIUS + 90, 96, 48);
    const atmoMat = new THREE.MeshBasicMaterial({
      color: 0x5fa8ff,
      transparent: true,
      opacity: 0.13,
      side: THREE.BackSide,
      depthWrite: false,
    });
    const atmosphere = new THREE.Mesh(atmoGeo, atmoMat);
    atmosphere.position.y = -EARTH_RADIUS;
    scene.add(atmosphere);
    disposables.push(atmoGeo, atmoMat);

    // Launch pad, for a sense of scale in the first seconds.
    const padGeo = new THREE.CircleGeometry(0.35, 48);
    const padMat = new THREE.MeshStandardMaterial({ color: 0x39424f, roughness: 1 });
    const pad = new THREE.Mesh(padGeo, padMat);
    pad.rotation.x = -Math.PI / 2;
    pad.position.y = 0.001;
    scene.add(pad);
    disposables.push(padGeo, padMat);

    const stars = buildStars(disposables);
    scene.add(stars);

    const rocket = buildRocket(disposables);
    scene.add(rocket);

    const exhaust = buildExhaust(disposables);
    rocket.add(exhaust.group);

    // --- Trail -------------------------------------------------------------
    // Preallocated to the telemetry length and filled once per run; scrubbing
    // then only moves the draw range. Rebuilding it per frame (the previous
    // approach) reallocated the whole position buffer every tick and, because
    // it appended on each frameIndex change, drew a zig-zag when scrubbing
    // backwards.
    const trailGeo = new THREE.BufferGeometry();
    const trailMat = new THREE.LineBasicMaterial({
      color: 0xff9a6b,
      transparent: true,
      opacity: 0.85,
    });
    const trailLine = new THREE.Line(trailGeo, trailMat);
    trailLine.frustumCulled = false;
    scene.add(trailLine);
    disposables.push(trailGeo, trailMat);
    trailRef.current = { line: trailLine, positions: new Float32Array(0), built: -1 };

    // --- Camera state (smoothed) ---
    const camTarget = new THREE.Vector3(0, 0.2, 0);
    const camPos = new THREE.Vector3(1.6, 0.9, 2.2);
    camera.position.copy(camPos);

    const skyColor = new THREE.Color();
    let elapsed = 0;

    // --- Render loop ---
    let rafId = 0;
    const clock = new THREE.Clock();

    const renderLoop = () => {
      rafId = requestAnimationFrame(renderLoop);

      const dt = Math.min(0.05, clock.getDelta());
      elapsed += dt;

      const { telemetry: tel, frameIndex: idx, maxThrust } = frameRef.current;
      const frame = tel[Math.min(idx, tel.length - 1)];

      const altKm = frame ? frame.position.y * M_TO_UNITS : 0;
      const downrangeKm = frame ? frame.position.x * M_TO_UNITS : 0;

      // Position and attitude. The model points +Y; atan2(vx, vy) is the
      // angle away from vertical, so negating it about Z pitches downrange.
      if (frame) {
        rocket.position.set(downrangeKm, altKm, 0);
        const speed = Math.hypot(frame.velocity.x, frame.velocity.y);
        if (speed > 1) {
          rocket.rotation.z = -Math.atan2(frame.velocity.x, frame.velocity.y);
        }
      }

      // Camera pulls back as the vehicle climbs, and the rocket is scaled to
      // match so it keeps a constant apparent size instead of shrinking to a
      // single pixel by the time it reaches apogee.
      const distance = clamp(3 + altKm * 0.55, 3, 2600);
      rocket.scale.setScalar(distance * 0.09);

      const orbit = elapsed * 0.06;
      const desired = new THREE.Vector3(
        downrangeKm + Math.sin(orbit) * distance * 0.45,
        altKm + distance * 0.28,
        Math.cos(orbit) * distance * 0.75,
      );

      // Critically damped-ish follow: snappy near the pad, smooth at altitude.
      camPos.lerp(desired, 1 - Math.exp(-2.5 * dt));
      camTarget.lerp(new THREE.Vector3(downrangeKm, altKm, 0), 1 - Math.exp(-4 * dt));
      camera.position.copy(camPos);
      camera.lookAt(camTarget);

      // Sky darkens toward space; stars fade in over the same band.
      const spaceT = clamp(altKm / SPACE_ALTITUDE, 0, 1);
      skyColor.copy(SKY_GROUND).lerp(SKY_SPACE, spaceT);
      (scene.background as THREE.Color).copy(skyColor);
      (stars.material as THREE.PointsMaterial).opacity = spaceT * 0.9;
      atmoMat.opacity = 0.13 * (1 - spaceT * 0.5);

      // Exhaust follows actual thrust, with a vacuum bell-flare at altitude.
      const thrust = frame ? frame.thrustMagnitude : 0;
      const burn = maxThrust > 0 ? clamp(thrust / maxThrust, 0, 1) : 0;
      const lit = burn > 0.01;
      exhaust.group.visible = lit;
      if (lit) {
        const flicker = 0.86 + Math.sin(elapsed * 42) * 0.07 + Math.random() * 0.07;
        const spread = 1 + spaceT * 1.6; // plume expands in vacuum
        exhaust.flame.scale.set(spread, burn * flicker * (1 + spaceT * 0.8), spread);
        exhaust.glow.scale.setScalar(burn * flicker * spread);
        (exhaust.flame.material as THREE.MeshBasicMaterial).opacity = 0.55 + burn * 0.4;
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

      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Points || obj instanceof THREE.Line) {
          obj.geometry?.dispose?.();
        }
      });
      for (const d of disposables) {
        d.dispose();
      }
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
    let maxThrust = 1;
    for (const f of telemetry) {
      if (f.thrustMagnitude > maxThrust) maxThrust = f.thrustMagnitude;
    }
    frameRef.current = { telemetry, frameIndex, maxThrust };

    const trail = trailRef.current;
    if (!trail) return;

    // Rebuild only when the run actually changes, not on every scrub tick.
    if (trail.built !== telemetry.length) {
      const positions = new Float32Array(Math.max(1, telemetry.length) * 3);
      for (let i = 0; i < telemetry.length; i++) {
        positions[i * 3] = telemetry[i].position.x * M_TO_UNITS;
        positions[i * 3 + 1] = telemetry[i].position.y * M_TO_UNITS;
        positions[i * 3 + 2] = 0;
      }
      trail.line.geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      trail.positions = positions;
      trail.built = telemetry.length;
    }

    // Scrubbing is now just a draw-range change — correct in both directions.
    trail.line.geometry.setDrawRange(0, Math.max(0, Math.min(frameIndex + 1, telemetry.length)));
    const attr = trail.line.geometry.getAttribute("position");
    if (attr) (attr as THREE.BufferAttribute).needsUpdate = true;
  }, [telemetry, frameIndex]);

  return <div ref={mountRef} style={{ width: "100%", height: "100%" }} />;
}
