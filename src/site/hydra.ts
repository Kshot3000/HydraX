import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'

/** A hydra built from stacks of coins. Payments run through it as light, from one head to another. */

const NECKS = 7
const SPACING = 0.082
const SAMPLES = 40
const FLOOR = -9.5 // where the necks begin, below the picture
const TRAVEL = 1.5 // seconds a payment takes on screen

interface Neck {
  root: THREE.Vector3
  end: THREE.Vector3
  size: number
  phase: number
  first: number
  count: number
}
interface Pulse {
  from: number
  to: number
  start: number
  landed: boolean
}
export interface HydraOptions {
  still: boolean
  /** Called when a payment reaches a head, with the head's place in the canvas. */
  onArrive?: (x: number, y: number) => void
}

const rand = (n: number) => {
  const x = Math.sin(n * 127.1) * 43758.5453
  return x - Math.floor(x)
}
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** A coin seen from the side: flat faces and a raised, rounded rim. */
function coinGeometry(segments: number) {
  const p = [[0, 0.3], [0.8, 0.3], [0.84, 0.5], [0.95, 0.5], [1, 0.32], [1, -0.32], [0.95, -0.5], [0.84, -0.5], [0.8, -0.3], [0, -0.3]]
  return new THREE.LatheGeometry(p.map(([x, y]) => new THREE.Vector2(x, y)).reverse(), segments)
}

// A head is a list of coins. `at` runs from the back of the skull to the snout.
type Piece = { at: number; up: number; side: number; w: number; h: number; tilt: number }
const HEAD: Piece[] = []
const width = (u: number) => (u < 0.3 ? mix(0.3, 0.56, smooth(0, 0.3, u)) : mix(0.56, 0.27, smooth(0.32, 0.9, u)) * Math.sqrt(1 - smooth(0.86, 1.03, u) * 0.93))
for (let i = 0; i < 7; i++) HEAD.push({ at: i * 0.075, up: 0.02 * i, side: 0, w: width(i / 21), h: width(i / 21) * 0.86, tilt: 0 })
for (let i = 7; i < 22; i++) {
  const u = i / 21
  const brow = Math.exp(-(((u - 0.45) / 0.12) ** 2)) * 0.07
  HEAD.push({ at: i * 0.075, up: 0.2 + brow - (u - 0.33) * 0.1, side: 0, w: width(u), h: width(u) * 0.52 + brow, tilt: -0.08 })
}
for (let i = 0; i < 13; i++) {
  const u = 0.33 + (i / 12) * 0.62
  HEAD.push({ at: 0.5 + i * 0.07, up: -0.16 - i * 0.017, side: 0, w: width(u + 0.06) * 0.84, h: width(u + 0.06) * 0.27, tilt: 0.24 })
}
for (const side of [-1, 1])
  for (let i = 0; i < 11; i++) {
    const t = i / 10
    HEAD.push({ at: 0.3 - t * 0.95, up: 0.36 + t * 0.42 - t * t * 0.1, side: side * (0.26 + t * 0.3), w: mix(0.15, 0.025, t), h: mix(0.15, 0.025, t), tilt: 0.45 })
  }

export function startHydra(canvas: HTMLCanvasElement, { still, onArrive }: HydraOptions) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
  const small = Math.min(innerWidth, innerHeight) < 700
  renderer.setPixelRatio(Math.min(devicePixelRatio, small ? 1.5 : 1.75))
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.08
  renderer.shadowMap.enabled = !small

  const scene = new THREE.Scene()
  scene.fog = new THREE.Fog('#0b4450', 13, 23)
  const pmrem = new THREE.PMREMGenerator(renderer)
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
  scene.environmentIntensity = 0.42
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 60)

  const sunlight = new THREE.DirectionalLight('#eafff6', 3.4)
  sunlight.position.set(5, 11, 7)
  sunlight.castShadow = true
  sunlight.shadow.mapSize.set(1024, 1024)
  Object.assign(sunlight.shadow.camera, { left: -9, right: 9, top: 9, bottom: -9, near: 1, far: 30 })
  sunlight.shadow.normalBias = 0.05
  const rim = new THREE.DirectionalLight('#35d6cf', 2.2)
  rim.position.set(-8, 2, -5)
  scene.add(sunlight, rim)

  // Water: light falls from the surface at the upper right and fades with depth.
  const water = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: { time: { value: 0 }, aspect: { value: 1 }, sun: { value: new THREE.Vector2(0.66, 1.18) } },
    vertexShader: 'varying vec2 v; void main() { v = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }',
    fragmentShader: `
      varying vec2 v; uniform float time, aspect; uniform vec2 sun;
      float ray(float a, float f, float s) { return 0.5 + 0.5 * sin(a * f + time * s); }
      void main() {
        vec2 d = v - sun; d.x *= aspect;
        float far = length(d), a = atan(d.x, -d.y);
        vec3 c = mix(vec3(0.027, 0.165, 0.2), vec3(0.043, 0.29, 0.34), smoothstep(0.0, 0.75, v.y));
        c = mix(c, vec3(0.13, 0.6, 0.6), exp(-far * 1.75) * 1.15);
        float rays = ray(a, 17.0, 0.21) * ray(a, 29.0, -0.16) + 0.5 * ray(a, 53.0, 0.3) * ray(a, 11.0, 0.1);
        c += vec3(0.26, 0.5, 0.45) * rays * exp(-far * 1.5) * 0.55;
        c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 200.0;
        gl_FragColor = vec4(c, 1.0);
      }`,
  })
  const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), water)
  backdrop.frustumCulled = false
  backdrop.renderOrder = -1
  scene.add(backdrop)

  const hydra = new THREE.Group()
  scene.add(hydra)

  const plan: [number, number, number, number, number][] = [
    // root x, end x, end y, end z, size
    [-1.5, -4.9, 0.1, 1.4, 0.86],
    [-1.0, -3.5, 2.75, -1.6, 0.84],
    [-0.4, -1.75, 1.0, 2.7, 1.05],
    [0.0, -0.2, 3.7, -0.6, 1.08],
    [0.5, 1.9, 1.35, 2.3, 1.0],
    [1.0, 3.55, 3.0, -1.3, 0.9],
    [1.5, 4.25, 0.1, 0.9, 0.88],
  ]
  let total = 0
  const necks: Neck[] = plan.map(([rx, ex, ey, ez, size], i) => {
    const neck = { root: new THREE.Vector3(rx, FLOOR, ez * 0.25 - 0.6), end: new THREE.Vector3(ex, ey, ez), size, phase: i * 1.7, first: total, count: 0 }
    neck.count = Math.round((Math.hypot(ex - rx, ey - FLOOR) * 1.2) / SPACING)
    total += neck.count + HEAD.length
    return neck
  })

  const geometry = coinGeometry(small ? 22 : 34)
  const glow = new THREE.InstancedBufferAttribute(new Float32Array(total), 1)
  glow.setUsage(THREE.DynamicDrawUsage)
  geometry.setAttribute('glow', glow)
  const material = new THREE.MeshStandardMaterial({ metalness: 0.42, roughness: 0.27 })
  material.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float glow; varying float vGlow;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlow = glow;')
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vGlow;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0, 0.6, 0.03), vGlow);')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1.0, 0.5, 0.02) * vGlow * 0.75;')
  }
  const coins = new THREE.InstancedMesh(geometry, material, total)
  coins.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  coins.castShadow = coins.receiveShadow = !small
  coins.frustumCulled = false
  hydra.add(coins)

  const deep = new THREE.Color('#064650')
  const pale = new THREE.Color('#8fe0d2')
  const tint = new THREE.Color()
  for (const n of necks)
    for (let i = 0; i < n.count + HEAD.length; i++) {
      const t = i / n.count
      tint.lerpColors(deep, pale, Math.min(1, smooth(0.25, 1.02, t) * 0.92 + 0.04))
      tint.multiplyScalar(0.62 + rand(n.first + i) * 0.5)
      coins.setColorAt(n.first + i, tint)
    }

  const eyes = new THREE.InstancedMesh(new THREE.SphereGeometry(0.085, 14, 10), new THREE.MeshStandardMaterial({ color: '#ffd23f', emissive: '#ffb400', emissiveIntensity: 0.9, roughness: 0.2 }), NECKS * 2)
  eyes.frustumCulled = false
  hydra.add(eyes)

  const pupils = new THREE.InstancedMesh(new THREE.SphereGeometry(0.04, 10, 8), new THREE.MeshStandardMaterial({ color: '#04181e', roughness: 0.1 }), NECKS * 2)
  pupils.frustumCulled = false
  hydra.add(pupils)

  // Bubbles drift up through the light.
  const bubbles = small ? 70 : 150
  const drift = new Float32Array(bubbles * 3)
  for (let i = 0; i < bubbles; i++) drift.set([(rand(i) - 0.5) * 22, (rand(i + 500) - 0.5) * 14, (rand(i + 900) - 0.5) * 12], i * 3)
  const dust = new THREE.BufferGeometry()
  dust.setAttribute('position', new THREE.BufferAttribute(drift, 3))
  scene.add(new THREE.Points(dust, new THREE.PointsMaterial({ color: '#c9f3ea', size: 0.045, transparent: true, opacity: 0.55, depthWrite: false })))

  const heads = necks.map((n) => n.end.clone())
  const pulses: Pulse[] = []
  const look = new THREE.Vector2()
  const eased = new THREE.Vector2()

  const c1 = new THREE.Vector3(), c2 = new THREE.Vector3(), end = new THREE.Vector3(), at = new THREE.Vector3(), before = new THREE.Vector3()
  const T = new THREE.Vector3(), U = new THREE.Vector3(), S = new THREE.Vector3(), N = new THREE.Vector3(), W = new THREE.Vector3()
  const m = new THREE.Matrix4()
  const UP = new THREE.Vector3(0, 1, 0)
  const points = Array.from({ length: SAMPLES + 1 }, () => new THREE.Vector3())
  const lengths = new Float32Array(SAMPLES + 1)

  function bezier(out: THREE.Vector3, a: THREE.Vector3, t: number) {
    const k = 1 - t
    return out.set(0, 0, 0).addScaledVector(a, k * k * k).addScaledVector(c1, 3 * k * k * t).addScaledVector(c2, 3 * k * t * t).addScaledVector(end, t * t * t)
  }
  const place = (i: number, pos: THREE.Vector3, normal: THREE.Vector3, up: THREE.Vector3, w: number, h: number, thick: number) => {
    S.crossVectors(normal, up)
    m.set(
      S.x * w, normal.x * thick, up.x * h, pos.x,
      S.y * w, normal.y * thick, up.y * h, pos.y,
      S.z * w, normal.z * thick, up.z * h, pos.z,
      0, 0, 0, 1,
    )
    coins.setMatrixAt(i, m)
  }

  function pose(time: number) {
    eased.lerp(look, still ? 1 : 0.05)
    necks.forEach((n, k) => {
      const lean = Math.sign(n.end.x || -1)
      const a = time * 0.55 + n.phase
      end.copy(n.end)
      end.x += Math.sin(a) * 0.32 + eased.x * 0.45
      end.y += Math.sin(a * 0.8 + 1) * 0.24 + eased.y * 0.3
      end.z += Math.cos(a * 0.7) * 0.3
      // The neck swings back, rises above the head and comes down onto it.
      c1.set(n.root.x - lean * 1.5 + Math.sin(a * 0.6) * 0.3, mix(-7, end.y, 0.45), n.root.z - 1)
      c2.set(end.x - lean * (0.9 + Math.cos(a * 0.9) * 0.2), end.y + 2.5, end.z - 2.1)
      for (let i = 0; i <= SAMPLES; i++) {
        bezier(points[i]!, n.root, i / SAMPLES)
        lengths[i] = i ? lengths[i - 1]! + points[i]!.distanceTo(points[i - 1]!) : 0
      }
      const L = lengths[SAMPLES]!
      let seg = 1
      before.copy(points[0]!)
      for (let i = 0; i < n.count; i++) {
        const t = i / (n.count - 1)
        while (seg < SAMPLES && lengths[seg]! < t * L) seg++
        const f = (t * L - lengths[seg - 1]!) / (lengths[seg]! - lengths[seg - 1]! || 1)
        at.lerpVectors(points[seg - 1]!, points[seg]!, f)
        // Smooth tangent: blend the directions of neighbouring segments.
        N.subVectors(points[seg]!, points[seg - 1]!).normalize()
        W.subVectors(points[Math.min(SAMPLES, seg + 1)]!, points[Math.max(0, seg - 1)]!).normalize()
        T.copy(N).lerp(W, 0.6).normalize()
        U.copy(UP).addScaledVector(T, -T.y)
        if (U.lengthSq() < 0.001) U.set(0, 0, 1).addScaledVector(T, -T.z)
        U.normalize()
        const g = glow.array[n.first + i]!
        const r = n.size * (mix(0.66, 0.3, smooth(0, 0.92, t)) + (rand(n.first + i * 3) - 0.5) * 0.035) * (1 + g * 0.2)
        place(n.first + i, at, T, U, r, r, (L / n.count) * 0.8)
      }
      // The head looks out of the water towards the viewer.
      T.subVectors(end, c2).normalize()
      W.set(lean * 0.55 + eased.x * 0.5, -0.12 + eased.y * 0.4 + Math.sin(a * 1.1) * 0.08, 0.85).normalize()
      T.lerp(W, 0.78).normalize()
      U.copy(UP).addScaledVector(T, -T.y).normalize()
      const side = new THREE.Vector3().crossVectors(T, U)
      const s = n.size * 1.12
      HEAD.forEach((p, i) => {
        const g = glow.array[n.first + n.count + i]!
        at.copy(end).addScaledVector(T, p.at * s).addScaledVector(U, p.up * s).addScaledVector(side, p.side * s)
        N.copy(T).multiplyScalar(Math.cos(p.tilt)).addScaledVector(U, -Math.sin(p.tilt)).normalize()
        W.copy(U).multiplyScalar(Math.cos(p.tilt)).addScaledVector(T, Math.sin(p.tilt)).normalize()
        place(n.first + n.count + i, at, N, W, p.w * s * (1 + g * 0.08), p.h * s * (1 + g * 0.08), 0.062 * s)
      })
      for (const e of [0, 1]) {
        at.copy(end).addScaledVector(T, 0.8 * s).addScaledVector(U, 0.34 * s).addScaledVector(side, (e ? 1 : -1) * 0.41 * s)
        m.makeScale(s, s, s).setPosition(at)
        eyes.setMatrixAt(k * 2 + e, m)
        at.addScaledVector(T, 0.05 * s).addScaledVector(side, (e ? 1 : -1) * 0.035 * s).addScaledVector(U, 0.012 * s)
        pupils.setMatrixAt(k * 2 + e, m.setPosition(at))
      }
      heads[k]!.copy(end).addScaledVector(T, 0.7 * s)
    })
    coins.instanceMatrix.needsUpdate = true
    eyes.instanceMatrix.needsUpdate = true
    pupils.instanceMatrix.needsUpdate = true
  }

  function light(time: number) {
    const g = glow.array as Float32Array
    g.fill(0)
    for (let q = pulses.length - 1; q >= 0; q--) {
      const p = pulses[q]!
      const x = ((time - p.start) / TRAVEL) * 2
      for (const [head, centre] of [[p.from, 1.12 - x * 1.12], [p.to, (x - 1) * 1.12]] as const) {
        const n = necks[head]!
        for (let i = 0; i < n.count + HEAD.length; i++) {
          const t = i < n.count ? i / n.count : 1 + HEAD[i - n.count]!.at * 0.06
          const w = Math.max(0, 1 - Math.abs(t - centre) / 0.085)
          if (w > 0) g[n.first + i] = Math.max(g[n.first + i]!, Math.min(1, w * 1.6))
        }
      }
      if (x >= 2 && !p.landed) {
        p.landed = true
        const v = screen(p.to)
        onArrive?.(v.x, v.y)
      }
      if (p.landed) {
        const n = necks[p.to]!
        const fade = Math.max(0, 1 - (x - 2) / 1.1)
        for (let i = n.count; i < n.count + HEAD.length; i++) g[n.first + i] = Math.max(g[n.first + i]!, fade)
        if (!fade) pulses.splice(q, 1)
      }
    }
    glow.needsUpdate = true
  }

  const v3 = new THREE.Vector3()
  const screen = (k: number) => {
    v3.copy(heads[k]!)
    hydra.localToWorld(v3).project(camera)
    return { x: ((v3.x + 1) / 2) * canvas.clientWidth, y: ((1 - v3.y) / 2) * canvas.clientHeight }
  }

  let clock = 0
  const pay = (from: number, to: number) => {
    if (pulses.length < 6) pulses.push({ from, to, start: clock, landed: false })
  }
  const someoneElse = (k: number) => (k + 1 + Math.floor(Math.random() * (NECKS - 1))) % NECKS

  function resize() {
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    if (!w || !h) return
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    const wide = w / h > 1.15
    // Beside the words on wide screens, above them on narrow ones.
    camera.position.set(0, 0.6, wide ? 17 : Math.min(27, Math.max(20.5, 13.5 / Math.max(0.42, w / h))))
    // Fit between the words and the right edge.
    const half = Math.tan((camera.fov * Math.PI) / 360) * camera.position.z * camera.aspect
    hydra.scale.setScalar(wide ? Math.min(1.05, half * 0.1) : 1)
    hydra.position.set(wide ? half * 0.51 : 0, wide ? -0.9 : 1.6, 0)
    camera.lookAt(0, 0.6, 0)
    ;(scene.fog as THREE.Fog).near = camera.position.z - 1.5
    ;(scene.fog as THREE.Fog).far = camera.position.z + 7
    camera.updateProjectionMatrix()
    water.uniforms.aspect!.value = w / h
    water.uniforms.sun!.value.set(wide ? 0.7 : 0.5, 1.15)
    if (still) draw()
  }

  function draw() {
    light(clock)
    pose(clock)
    water.uniforms.time!.value = clock
    renderer.render(scene, camera)
  }

  let frame = 0
  let last = 0
  let nextPay = 0.6
  let slow = 0
  const tick = (now: number) => {
    frame = requestAnimationFrame(tick)
    const dt = Math.min(0.05, (now - last) / 1000 || 0)
    last = now
    clock += dt
    // Give up some sharpness and the shadows on devices that can't keep up.
    slow = dt > 0.03 ? slow + 1 : Math.max(0, slow - 1)
    if (slow > 30 && renderer.getPixelRatio() > 1) {
      renderer.setPixelRatio(1)
      sunlight.castShadow = false
      resize()
    }
    if (clock > nextPay) {
      const from = Math.floor(Math.random() * NECKS)
      pay(from, someoneElse(from))
      nextPay = clock + 1.5 + Math.random() * 1.4
    }
    for (let i = 0; i < bubbles; i++) {
      const y = drift[i * 3 + 1]! + dt * (0.12 + rand(i) * 0.3)
      drift[i * 3 + 1] = y > 7 ? -7 : y
    }
    dust.attributes.position!.needsUpdate = true
    draw()
  }
  const run = (on: boolean) => {
    cancelAnimationFrame(frame)
    if (on && !still) {
      last = performance.now()
      frame = requestAnimationFrame(tick)
    }
  }

  if (still) {
    // One frame, with a payment under way.
    clock = 4
    pulses.push({ from: 0, to: 4, start: clock - TRAVEL * 0.93, landed: false }, { from: 6, to: 1, start: clock - TRAVEL * 0.86, landed: false })
  }
  new ResizeObserver(resize).observe(canvas)
  resize()
  draw()

  return {
    run,
    look: (x: number, y: number) => look.set(x, y),
    /** Sends a payment from the head nearest to a point in the canvas. */
    payFrom(x: number, y: number) {
      const distance = heads.map((_, k) => {
        const p = screen(k)
        return Math.hypot(p.x - x, p.y - y)
      })
      const nearest = distance.indexOf(Math.min(...distance))
      pay(nearest, someoneElse(nearest))
    },
  }
}
