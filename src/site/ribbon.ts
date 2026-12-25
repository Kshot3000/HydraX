const STOPS = [[23, 70, 255], [0, 178, 255], [120, 90, 255], [255, 92, 120], [255, 186, 60]] as const
const BANDS = 90

/** A ribbon of colour that flows behind the phone. */
export function startRibbon(canvas: HTMLCanvasElement) {
  const x = canvas.getContext('2d')
  if (!x) return
  let w = 0
  let h = 0
  const colours = Array.from({ length: BANDS }, (_, i) => {
    const q = (i / BANDS) * (STOPS.length - 1)
    const [a, b] = [STOPS[Math.floor(q)]!, STOPS[Math.ceil(q)]!]
    return `rgba(${a.map((v, j) => Math.round(v + (b[j]! - v) * (q % 1))).join()},${0.55 + 0.4 * Math.sin((i / BANDS) * Math.PI)})`
  })
  const draw = (t: number) => {
    x.clearRect(0, 0, w, h)
    const narrow = w < 860
    const width = narrow ? 190 : 260
    // Rises from the lower left to the upper right, and passes behind the phone.
    const y = (px: number, f: number) => {
      const p = px / w
      const rise = narrow ? 0.94 - p * 0.42 : 1.12 - Math.pow(p, 1.7) * 0.95
      return h * rise + (f - 0.5) * width * (1 + 0.75 * Math.sin(p * 3.1 + 0.5 + t * 0.12)) + Math.sin(p * 4.2 + f * 2.1 + t * 0.25) * 46
    }
    x.lineWidth = narrow ? 6 : 8
    colours.forEach((colour, i) => {
      x.beginPath()
      for (let px = -16; px <= w + 16; px += 16) x.lineTo(px, y(px, i / BANDS))
      x.strokeStyle = colour
      x.stroke()
    })
  }
  new ResizeObserver(() => {
    const d = Math.min(2, devicePixelRatio)
    w = canvas.clientWidth
    h = canvas.clientHeight
    canvas.width = w * d
    canvas.height = h * d
    x.setTransform(d, 0, 0, d, 0, 0)
    draw(performance.now() / 1000)
  }).observe(canvas)
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  let frame = 0
  const tick = (now: number) => {
    draw(now / 1000)
    frame = requestAnimationFrame(tick)
  }
  new IntersectionObserver(([e]) => {
    cancelAnimationFrame(frame)
    if (e!.isIntersecting) frame = requestAnimationFrame(tick)
  }).observe(canvas)
}
