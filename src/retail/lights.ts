const MAX_LINES = 240
const TRAVEL = 900
const MAX_PULSES = 400

interface Curve {
  from: [number, number]
  a: [number, number]
  b: [number, number]
  to: [number, number]
}
const at = (c: Curve, t: number, i: 0 | 1) => {
  const u = 1 - t
  return u * u * u * c.from[i] + 3 * u * u * t * c.a[i] + 3 * u * t * t * c.b[i] + t * t * t * c.to[i]
}

/** Every store is the end of a line, and each sale runs down it as light to the one head they share. */
export function startLights(canvas: HTMLCanvasElement, stores: number): { sale: (store: number) => void; stop: () => void } {
  const c = canvas.getContext('2d')!
  const still = document.createElement('canvas')
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
  const lines = Math.max(1, Math.min(stores, MAX_LINES))
  const glow = new Float32Array(lines)
  let curves: Curve[] = []
  let pulses: { line: number; began: number }[] = []
  let [w, h, d] = [0, 0, 1]

  const lay = () => {
    d = Math.min(2, devicePixelRatio)
    w = canvas.clientWidth
    h = canvas.clientHeight
    canvas.width = still.width = w * d
    canvas.height = still.height = h * d
    const reach = w * 0.47
    const base: [number, number] = [w / 2, h]
    curves = Array.from({ length: lines }, (_, k) => {
      const u = lines === 1 ? 0 : (k / (lines - 1)) * 2 - 1
      // Neighbours end at different heights, so that many stores still read as single points.
      const top = 16 + Math.abs(u) ** 1.7 * h * 0.42 + ((k * 7) % 5) * h * 0.035
      return { from: [w / 2 + u * reach, top], a: [w / 2 + u * reach * 0.86, top + (h - top) * 0.42], b: [w / 2 + u * reach * 0.12, h * 0.52], to: base }
    })
    const s = still.getContext('2d')!
    s.setTransform(d, 0, 0, d, 0, 0)
    s.globalCompositeOperation = 'lighter'
    s.lineWidth = 1
    for (const [k, v] of curves.entries()) {
      const u = lines === 1 ? 0 : (k / (lines - 1)) * 2 - 1
      const light = s.createLinearGradient(0, v.from[1], 0, h)
      light.addColorStop(0, `hsla(${212 + u * 26}, 100%, 78%, ${lines > 80 ? 0.3 : 0.5})`)
      light.addColorStop(1, 'hsla(224, 100%, 62%, 0.08)')
      s.strokeStyle = light
      s.beginPath()
      s.moveTo(...v.from)
      s.bezierCurveTo(...v.a, ...v.b, ...v.to)
      s.stroke()
    }
  }

  const draw = (now: number) => {
    c.setTransform(1, 0, 0, 1, 0, 0)
    c.globalCompositeOperation = 'source-over'
    c.clearRect(0, 0, canvas.width, canvas.height)
    if (still.width && still.height) c.drawImage(still, 0, 0)
    c.setTransform(d, 0, 0, d, 0, 0)
    c.globalCompositeOperation = 'lighter'
    c.lineCap = 'round'
    pulses = pulses.filter((p) => now - p.began < TRAVEL)
    for (const p of pulses) {
      const v = curves[p.line]!
      const t = ((now - p.began) / TRAVEL) ** 1.25
      for (let i = 0; i < 7; i++) {
        const [t0, t1] = [Math.max(0, t - i * 0.022), Math.max(0, t - (i + 1) * 0.022)]
        c.strokeStyle = `rgba(190, 215, 255, ${0.95 - i * 0.13})`
        c.lineWidth = 2.6 - i * 0.25
        c.beginPath()
        c.moveTo(at(v, t0, 0), at(v, t0, 1))
        c.lineTo(at(v, t1, 0), at(v, t1, 1))
        c.stroke()
      }
    }
    for (const [k, v] of curves.entries()) {
      const g = (glow[k]! *= 0.95)
      c.fillStyle = `rgba(214, 229, 255, ${0.55 + g * 0.45})`
      c.beginPath()
      c.arc(...v.from, (lines > 80 ? 1.4 : 2.2) + g * 3, 0, 7)
      c.fill()
    }
  }

  let frame = 0
  const tick = (now: number) => {
    draw(now)
    // Nothing moves between sales, so nothing is drawn.
    frame = pulses.length || glow.some((g) => g > 0.01) ? requestAnimationFrame(tick) : 0
  }
  const wake = () => (frame ||= requestAnimationFrame(tick))
  const watch = new ResizeObserver(() => {
    lay()
    draw(performance.now())
    wake()
  })
  watch.observe(canvas)
  return {
    sale(store) {
      const line = store % lines
      glow[line] = 1
      if (!calm && pulses.length < MAX_PULSES) pulses.push({ line, began: performance.now() })
      wake()
    },
    stop() {
      watch.disconnect()
      cancelAnimationFrame(frame)
    },
  }
}
