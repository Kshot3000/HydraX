const HEADS = 9
const STRANDS = 18

export interface Fan {
  /** Where the lines rise from, and the highest point they reach. */
  x: number
  bottom: number
  top: number
  /** How far the outermost lines end from the middle, and how much lower. */
  reach: number
  drop: number
}

/** Fine lines of light that rise together and branch, like Hydra's heads. */
export function startLines(canvas: HTMLCanvasElement, shape: (w: number, h: number) => Fan) {
  const c = canvas.getContext('2d')
  if (!c) return
  let w = 0
  let h = 0
  let fan: Fan
  const draw = (t: number) => {
    c.clearRect(0, 0, w, h)
    c.globalCompositeOperation = 'lighter'
    c.lineWidth = 1.1
    const { x, bottom, top, reach, drop } = fan
    const tall = bottom - top
    for (let k = 0; k < HEADS; k++) {
      const u = (k / (HEADS - 1)) * 2 - 1
      const endX = x + u * reach
      const endY = top + Math.abs(u) ** 1.4 * drop + Math.sin(t * 0.4 + k) * 8
      const light = c.createLinearGradient(0, bottom, 0, endY)
      light.addColorStop(0, '#2b5cff00')
      light.addColorStop(0.35, `hsla(${222 - Math.abs(u) * 25}, 100%, 64%, 0.6)`)
      light.addColorStop(0.8, `hsla(${205 + u * 30}, 100%, 80%, 0.9)`)
      light.addColorStop(1, '#ffffff00')
      c.strokeStyle = light
      for (let i = 0; i < STRANDS; i++) {
        const s = i / (STRANDS - 1) - 0.5
        const sway = Math.sin(t * 0.3 + k * 1.3 + s * 2) * 12
        c.beginPath()
        c.moveTo(x + s * reach * 0.16, bottom)
        c.bezierCurveTo(x + u * reach * 0.15 + s * reach * 0.25, bottom - tall * 0.45, endX - u * reach * 0.6 + s * reach * 0.4 + sway, endY + tall * 0.2, endX + s * 12, endY + Math.abs(s) * 80)
        c.stroke()
      }
    }
  }
  new ResizeObserver(() => {
    const d = Math.min(2, devicePixelRatio)
    w = canvas.clientWidth
    h = canvas.clientHeight
    canvas.width = w * d
    canvas.height = h * d
    c.setTransform(d, 0, 0, d, 0, 0)
    fan = shape(w, h)
    draw(3)
  }).observe(canvas)
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
  let frame = 0
  const tick = (now: number) => {
    draw(3 + now / 1000)
    frame = requestAnimationFrame(tick)
  }
  new IntersectionObserver(([e]) => {
    cancelAnimationFrame(frame)
    if (e!.isIntersecting) frame = requestAnimationFrame(tick)
  }).observe(canvas)
}
