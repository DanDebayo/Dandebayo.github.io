// Live viewport on the home page.
//
// A full screen fragment shader raymarches a small scene: five spheres
// blended with a smooth minimum, standing on an editor style grid floor.
// The toolbar switches between the final image and three debug views
// (normals, depth, raymarch step count), the way an engine's buffer
// visualisation does. Frame time is measured, and the render resolution
// scales itself to hold a steady frame rate.
//
// Plain WebGL 1, no libraries.

(function () {
  "use strict";

  const root = document.querySelector("[data-viewport]");
  if (!root) return;

  const canvas = root.querySelector("canvas");
  const stage = root.querySelector(".vp-stage");
  const tabs = Array.from(root.querySelectorAll("[data-mode]"));
  const statFrame = root.querySelector("[data-stat='frame']");
  const statRes = root.querySelector("[data-stat='res']");
  const gizmo = root.querySelector(".gizmo");
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");

  // ---------------------------------------------------------------- shaders

  const VERT = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

  const FRAG = `
precision highp float;

uniform vec2  uRes;
uniform float uTime;
uniform float uMode;      // 0 lit, 1 normals, 2 depth, 3 steps
uniform vec3  uCamPos;
uniform vec3  uCamRight;
uniform vec3  uCamUp;
uniform vec3  uCamFwd;

const vec3  BG        = vec3(26.0, 28.0, 33.0) / 255.0;   // page background, sRGB
const int   MAX_STEPS = 96;
const float MAX_DIST  = 28.0;

// Polynomial smooth minimum: blends two distances over a radius k.
float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

vec3 blobCentre(float i, float t) {
  float a = t * (0.32 + 0.09 * i) + i * 1.9;
  return vec3(1.1 * sin(a * 1.3 + i),
              0.85 + 0.34 * sin(a * 0.9 + i * 2.1),
              1.1 * cos(a + i * 0.7));
}

float blobs(vec3 p) {
  float d = 1e5;
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    d = smin(d, length(p - blobCentre(fi, uTime)) - (0.27 + 0.05 * fi), 0.4);
  }
  return d;
}

// x: distance, y: material (1 blobs, 0 floor)
vec2 map(vec3 p) {
  float b = blobs(p);
  float g = p.y;
  return b < g ? vec2(b, 1.0) : vec2(g, 0.0);
}

vec3 calcNormal(vec3 p) {
  const vec2 e = vec2(1.0, -1.0) * 0.0008;
  return normalize(e.xyy * map(p + e.xyy).x + e.yyx * map(p + e.yyx).x +
                   e.yxy * map(p + e.yxy).x + e.xxx * map(p + e.xxx).x);
}

float softShadow(vec3 ro, vec3 rd) {
  float res = 1.0;
  float t = 0.03;
  for (int i = 0; i < 32; i++) {
    float h = blobs(ro + rd * t);
    res = min(res, 9.0 * h / t);
    t += clamp(h, 0.02, 0.25);
    if (res < 0.002 || t > 6.0) break;
  }
  return clamp(res, 0.0, 1.0);
}

float ambientOcclusion(vec3 p, vec3 n) {
  float occ = 0.0;
  float sca = 1.0;
  for (int i = 0; i < 5; i++) {
    float h = 0.02 + 0.11 * float(i);
    occ += (h - map(p + n * h).x) * sca;
    sca *= 0.85;
  }
  return clamp(1.0 - 1.2 * occ, 0.0, 1.0);
}

// Inferno colour map, polynomial fit (sRGB out).
vec3 inferno(float t) {
  const vec3 c0 = vec3(0.0002189403691192265, 0.001651004631001012, -0.01948089843709184);
  const vec3 c1 = vec3(0.1065134194856116, 0.5639564367884091, 3.932712388889277);
  const vec3 c2 = vec3(11.60249308247187, -3.972853965665698, -15.9423941062914);
  const vec3 c3 = vec3(-41.70399613139459, 17.43639888205313, 44.35414519872813);
  const vec3 c4 = vec3(77.162935699427, -33.40235894210092, -81.80730925738993);
  const vec3 c5 = vec3(-71.31942824499214, 32.62606426397723, 73.20951985803202);
  const vec3 c6 = vec3(25.13112622477341, -12.24266895238567, -23.07032500287172);
  return c0 + t * (c1 + t * (c2 + t * (c3 + t * (c4 + t * (c5 + t * c6)))));
}

// Editor floor grid, with the X axis in red and the Z axis in blue.
vec3 floorColour(vec3 base, vec2 xz, float t) {
  vec2 g = abs(fract(xz * 2.0 + 0.5) - 0.5) / 2.0;
  float w = 0.004 + 0.0022 * t;
  float line = 1.0 - smoothstep(0.0, w, min(g.x, g.y));
  float fade = exp(-0.02 * t * t);
  vec3 c = mix(base, vec3(0.055, 0.058, 0.068), line * fade);
  float ax = 1.0 - smoothstep(0.0, w * 1.4, abs(xz.y));
  float az = 1.0 - smoothstep(0.0, w * 1.4, abs(xz.x));
  c = mix(c, vec3(0.55, 0.10, 0.10), ax * fade);
  c = mix(c, vec3(0.10, 0.22, 0.60), az * fade);
  return c;
}

void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  vec3 ro = uCamPos;
  vec3 rd = normalize(p.x * uCamRight + p.y * uCamUp + 1.7 * uCamFwd);

  float t = 0.0;
  float steps = 0.0;
  float mat = -1.0;
  for (int i = 0; i < MAX_STEPS; i++) {
    vec2 h = map(ro + rd * t);
    steps += 1.0;
    if (h.x < 0.0006 * t + 0.0004) { mat = h.y; break; }
    t += h.x;
    if (t > MAX_DIST) break;
  }

  // Step count view: every pixel, hit or miss, shows its cost.
  if (uMode > 2.5) {
    gl_FragColor = vec4(clamp(inferno(steps / float(MAX_STEPS)), 0.0, 1.0), 1.0);
    return;
  }

  if (mat < 0.0) {
    gl_FragColor = vec4(uMode > 1.5 ? vec3(0.0) : BG, 1.0);
    return;
  }

  vec3 pos = ro + rd * t;
  vec3 n = calcNormal(pos);

  if (uMode > 1.5) {                       // depth
    float d = 1.0 - clamp((t - 3.5) / 8.0, 0.0, 1.0);
    gl_FragColor = vec4(vec3(d * d), 1.0);
    return;
  }
  if (uMode > 0.5) {                       // normals
    gl_FragColor = vec4(n * 0.5 + 0.5, 1.0);
    return;
  }

  // Lit
  vec3 L = normalize(vec3(0.55, 0.78, -0.32));
  vec3 keyCol = vec3(1.0, 0.84, 0.66) * 2.6;
  vec3 skyCol = vec3(0.30, 0.38, 0.62);
  float occ = ambientOcclusion(pos, n);
  float sha = softShadow(pos + n * 0.002, L);
  float dif = clamp(dot(n, L), 0.0, 1.0) * sha;
  float sky = 0.5 + 0.5 * n.y;

  vec3 col;
  if (mat > 0.5) {
    vec3 alb = vec3(0.74, 0.74, 0.77);
    float fre = pow(clamp(1.0 + dot(n, rd), 0.0, 1.0), 4.0);
    float bou = clamp(0.4 - 0.6 * n.y, 0.0, 1.0);
    vec3 hv = normalize(L - rd);
    float spe = pow(clamp(dot(n, hv), 0.0, 1.0), 40.0) * dif;
    col = alb * (keyCol * dif + skyCol * sky * (0.25 + 0.75 * occ) + vec3(0.22, 0.13, 0.07) * bou * occ);
    col += keyCol * spe * 0.22;
    col += skyCol * fre * occ * 0.8;
  } else {
    float pool = smoothstep(4.5, 0.4, length(pos.xz));   // light falls off away from the centre
    vec3 alb = floorColour(vec3(0.07, 0.072, 0.082), pos.xz, t);
    col = alb * (keyCol * dif * pool + skyCol * sky * occ * 0.7);
  }

  col = col / (1.0 + col);                 // Reinhard tone map
  col = pow(col, vec3(1.0 / 2.2));         // to sRGB
  col = mix(BG, col, exp(-0.0045 * t * t));
  gl_FragColor = vec4(col, 1.0);
}
`;

  // ------------------------------------------------------------- setup

  const gl = canvas.getContext("webgl", { antialias: false, alpha: false, powerPreference: "high-performance" });

  function fallback() {
    root.classList.add("no-gl");
    tabs.forEach((b) => (b.disabled = true));
    if (statFrame) statFrame.textContent = "Still image";
    if (statRes) statRes.textContent = "WebGL is off";
  }

  if (!gl) {
    fallback();
    return;
  }

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      console.warn(gl.getShaderInfoLog(s));
      return null;
    }
    return s;
  }

  const vs = compile(gl.VERTEX_SHADER, VERT);
  const fs = compile(gl.FRAGMENT_SHADER, FRAG);
  const prog = gl.createProgram();
  if (vs && fs) {
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
  }
  if (!vs || !fs || !gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    fallback();
    return;
  }
  gl.useProgram(prog);

  // One triangle that covers the whole screen.
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const aPos = gl.getAttribLocation(prog, "aPos");
  gl.enableVertexAttribArray(aPos);
  gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

  const U = {};
  ["uRes", "uTime", "uMode", "uCamPos", "uCamRight", "uCamUp", "uCamFwd"].forEach(
    (n) => (U[n] = gl.getUniformLocation(prog, n))
  );

  // ------------------------------------------------------------- state

  const state = {
    mode: 0,
    yaw: 0.6,
    pitch: 0.32,
    distance: 6.0,
    time: 2.2,
    scale: 1,          // dynamic resolution scale
    running: false,
    visible: true,
    dragging: false,
    lastX: 0,
    lastY: 0,
    lastFrame: 0,
    frameMs: 16.7,
    samples: 0,
    sampleSum: 0,
    lastHud: 0
  };

  const target = [0, 0.7, 0];

  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => {
    const l = Math.hypot(a[0], a[1], a[2]);
    return [a[0] / l, a[1] / l, a[2] / l];
  };

  function camera() {
    const cp = Math.cos(state.pitch);
    const pos = [
      target[0] + state.distance * cp * Math.sin(state.yaw),
      target[1] + state.distance * Math.sin(state.pitch),
      target[2] + state.distance * cp * Math.cos(state.yaw)
    ];
    const fwd = norm(sub(target, pos));
    const right = norm(cross(fwd, [0, 1, 0]));
    const up = cross(right, fwd);
    return { pos, fwd, right, up };
  }

  // ------------------------------------------------------------- sizing

  function cssSize() {
    const r = stage.getBoundingClientRect();
    return { w: Math.max(1, r.width), h: Math.max(1, r.height) };
  }

  function applySize() {
    const { w, h } = cssSize();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const rw = Math.max(1, Math.round(w * dpr * state.scale));
    const rh = Math.max(1, Math.round(h * dpr * state.scale));
    if (canvas.width !== rw || canvas.height !== rh) {
      canvas.width = rw;
      canvas.height = rh;
    }
    state.distance = w / h < 1.05 ? 6.3 : 6.0;
  }

  // ------------------------------------------------------------- drawing

  function render() {
    applySize();
    const cam = camera();
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(U.uRes, canvas.width, canvas.height);
    gl.uniform1f(U.uTime, state.time);
    gl.uniform1f(U.uMode, state.mode);
    gl.uniform3fv(U.uCamPos, cam.pos);
    gl.uniform3fv(U.uCamRight, cam.right);
    gl.uniform3fv(U.uCamUp, cam.up);
    gl.uniform3fv(U.uCamFwd, cam.fwd);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    drawGizmo(cam);
  }

  // Axis gizmo: project the world axes onto the screen.
  const AXES = [
    { key: "x", v: [1, 0, 0] },
    { key: "y", v: [0, 1, 0] },
    { key: "z", v: [0, 0, 1] }
  ];
  function drawGizmo(cam) {
    if (!gizmo) return;
    const len = 22;
    const items = AXES.map((a) => {
      const sx = a.v[0] * cam.right[0] + a.v[1] * cam.right[1] + a.v[2] * cam.right[2];
      const sy = a.v[0] * cam.up[0] + a.v[1] * cam.up[1] + a.v[2] * cam.up[2];
      const depth = a.v[0] * cam.fwd[0] + a.v[1] * cam.fwd[1] + a.v[2] * cam.fwd[2];
      return { key: a.key, x: 32 + sx * len, y: 32 - sy * len, depth };
    });
    items.sort((a, b) => b.depth - a.depth);
    items.forEach((it, i) => {
      const g = gizmo.querySelector(`[data-axis='${it.key}']`);
      g.querySelector("line").setAttribute("x2", it.x.toFixed(1));
      g.querySelector("line").setAttribute("y2", it.y.toFixed(1));
      g.querySelector("circle").setAttribute("cx", it.x.toFixed(1));
      g.querySelector("circle").setAttribute("cy", it.y.toFixed(1));
      g.querySelector("text").setAttribute("x", it.x.toFixed(1));
      g.querySelector("text").setAttribute("y", (it.y + 3.2).toFixed(1));
      gizmo.appendChild(g); // farthest first, nearest drawn last
    });
  }

  function updateHud(now, force) {
    if (!force && now - state.lastHud < 300) return;
    state.lastHud = now;
    if (statFrame) {
      statFrame.textContent = state.running
        ? `${state.frameMs.toFixed(1)} ms  ${Math.round(1000 / state.frameMs)} fps`
        : motion.matches ? "Still frame" : "Paused";
    }
    if (statRes) statRes.textContent = `${canvas.width} x ${canvas.height}  scale ${state.scale.toFixed(2)}`;
  }

  // Dynamic resolution: aim for about 60 fps without wasting the GPU.
  function adaptResolution(ms) {
    state.sampleSum += ms;
    state.samples += 1;
    if (state.samples < 20) return;
    const avg = state.sampleSum / state.samples;
    state.samples = 0;
    state.sampleSum = 0;
    if (avg > 21 && state.scale > 0.4) state.scale = Math.max(0.4, state.scale * 0.85);
    else if (avg < 14 && state.scale < 1) state.scale = Math.min(1, state.scale * 1.08);
  }

  function frame(now) {
    if (!state.running) return;
    const dt = Math.min((now - state.lastFrame) / 1000, 0.1);
    const ms = now - state.lastFrame;
    state.lastFrame = now;
    state.frameMs = state.frameMs * 0.9 + ms * 0.1;
    state.time += dt;
    if (!state.dragging) state.yaw += dt * 0.12;
    adaptResolution(ms);
    render();
    updateHud(now);
    requestAnimationFrame(frame);
  }

  function start() {
    if (state.running || motion.matches || !state.visible || document.hidden) return;
    state.running = true;
    state.lastFrame = performance.now();
    requestAnimationFrame(frame);
  }

  function stop() {
    state.running = false;
    updateHud(performance.now(), true);
  }

  // Render once when the animation isn't running.
  function still() {
    if (!state.running) {
      render();
      updateHud(performance.now(), true);
    }
  }

  // ------------------------------------------------------------- input

  tabs.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.mode = Number(btn.dataset.mode);
      tabs.forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
      root.dataset.view = btn.dataset.name;
      still();
    });
  });

  canvas.addEventListener("pointerdown", (e) => {
    state.dragging = true;
    state.lastX = e.clientX;
    state.lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add("is-dragging");
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!state.dragging) return;
    state.yaw -= (e.clientX - state.lastX) * 0.008;
    state.pitch = Math.min(1.15, Math.max(0.08, state.pitch + (e.clientY - state.lastY) * 0.006));
    state.lastX = e.clientX;
    state.lastY = e.clientY;
    still();
  });
  const endDrag = () => {
    state.dragging = false;
    canvas.classList.remove("is-dragging");
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  if ("IntersectionObserver" in window) {
    new IntersectionObserver((entries) => {
      state.visible = entries[0].isIntersecting;
      state.visible ? start() : stop();
    }).observe(stage);
  }
  document.addEventListener("visibilitychange", () => (document.hidden ? stop() : start()));
  motion.addEventListener("change", () => (motion.matches ? (stop(), still()) : start()));
  window.addEventListener("resize", still);

  root.classList.add("is-live");
  render();
  updateHud(performance.now(), true);
  start();
})();
