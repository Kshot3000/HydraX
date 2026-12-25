/** Drawings that fit themselves to the width they get, and payments that move along them. */

const NS = 'http://www.w3.org/2000/svg'
const visible = new WeakMap<Element, boolean>()
const watcher = new IntersectionObserver((list) => list.forEach((e) => visible.set(e.target, e.isIntersecting)))

/** Redraws on resize, and calls the returned function with the seconds passed while on screen. */
function drawing(svg: SVGSVGElement, still: boolean, draw: (w: number, h: number) => (t: number) => void) {
  let step: ((t: number) => void) | null = null
  let size = ''
  new ResizeObserver(() => {
    const [w, h] = [svg.clientWidth, svg.clientHeight]
    if (!w || !h || size === `${w} ${h}`) return
    size = `${w} ${h}`
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
    step = draw(w, h)
    step(4)
  }).observe(svg)
  if (still) return
  watcher.observe(svg)
  let time = 4
  let last = 0
  const tick = (now: number) => {
    if (visible.get(svg)) {
      time += Math.min(0.05, (now - last) / 1000)
      step?.(time)
    }
    last = now
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

const coin = (r: number) => `<g class="coin"><circle r="${r}" cy="${r * 0.16}" fill="#c08d00"/><circle r="${r}" fill="#ffd23f"/><circle r="${r * 0.7}" fill="none" stroke="#e0ac17" stroke-width="${r * 0.13}"/></g>`

function pathOf(d: string) {
  const p = document.createElementNS(NS, 'path')
  p.setAttribute('d', d)
  return p
}
const move = (el: Element, path: SVGPathElement, length: number, t: number) => {
  const { x, y } = path.getPointAtLength(length * t)
  el.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`)
}

/** One payment to twenty people. */
export function drawFan(svg: SVGSVGElement, still: boolean) {
  drawing(svg, still, (w, h) => {
    const n = 20
    const r = Math.max(9, Math.min(17, h / 32))
    const start = { x: r * 3.2, y: h / 2 }
    const ends = Array.from({ length: n }, (_, i) => {
      const t = i / (n - 1)
      const a = (t - 0.5) * Math.PI
      return { x: w - r * 1.6 - (1 - Math.cos(a)) * w * 0.3, y: r * 1.4 + t * (h - r * 2.8) }
    })
    const ways = ends.map((e) => `M${start.x} ${start.y}C${w * 0.38} ${start.y} ${w * 0.36} ${e.y} ${e.x} ${e.y}`)
    svg.innerHTML = `
      <g fill="none" stroke-width="${r * 0.42}" stroke-linecap="round">${ways.map((d, i) => `<path d="${d}" stroke="${i % 2 ? '#1f7f86' : '#2f979a'}"/>`).join('')}</g>
      ${ends.map((e) => `<circle class="end" cx="${e.x}" cy="${e.y}" r="${r}" fill="#7fd0c9"/>`).join('')}
      <circle cx="${start.x}" cy="${start.y}" r="${r * 3}" fill="#f1f7f6"/><text x="${start.x}" y="${start.y}" dy=".34em" text-anchor="middle" font-size="${r * 1.7}" font-weight="700" fill="#0b3c49">You</text>
      ${ways.map(() => coin(r * 0.72)).join('')}`
    const paths = ways.map(pathOf)
    const lengths = paths.map((p) => p.getTotalLength())
    const coins = svg.querySelectorAll('.coin')
    const dots = svg.querySelectorAll('.end')
    return (time) => {
      const t = still ? 0.62 : (time % 3.4) / 1.5
      const eased = t < 1 ? t * t * (3 - 2 * t) : 1
      coins.forEach((c, i) => {
        c.setAttribute('visibility', t < 1 ? 'visible' : 'hidden')
        if (t < 1) move(c, paths[i]!, lengths[i]!, eased)
      })
      dots.forEach((d) => d.setAttribute('fill', t >= 1 && t < 1.9 ? '#ffd23f' : '#7fd0c9'))
    }
  })
}

/** Money going down from Cardano, moving between people in the head, and coming back up. */
export function drawDive(svg: SVGSVGElement, still: boolean) {
  drawing(svg, still, (w, h) => {
    const top = h * 0.36
    const r = Math.max(10, Math.min(20, w / 62))
    const at = (x: number, y: number) => ({ x: w * x, y: h * y })
    const wallet = at(0.13, 0.17)
    const home = at(0.87, 0.36)
    const you = at(0.3, 0.72)
    const people = [you, at(0.43, 0.56), at(0.5, 0.86), at(0.6, 0.6), at(0.7, 0.8)]
    const wave = (y: number, a: number, shift: number) => {
      let d = `M0 ${y + a * Math.sin(shift)}`
      for (let x = 0; x <= w + 12; x += 12) d += `L${x} ${(y + a * Math.sin(x / (w / 14 + 26) + shift)).toFixed(1)}`
      return d
    }
    const sea = (d: string) => `${d}L${w} ${h}L0 ${h}Z`
    const down = `M${wallet.x} ${wallet.y}C${w * 0.15} ${h * 0.6} ${w * 0.17} ${you.y} ${you.x} ${you.y}`
    const last = people[4]!
    const up = `M${last.x} ${last.y}C${w * 0.82} ${last.y} ${w * 0.86} ${h * 0.6} ${home.x} ${h * 0.19}`
    const hops = [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2], [2, 4]] as const
    const arc = (a: { x: number; y: number }, b: { x: number; y: number }) => `M${a.x} ${a.y}Q${(a.x + b.x) / 2} ${Math.min(a.y, b.y) - h * 0.07} ${b.x} ${b.y}`
    const links = people.flatMap((a, i) => people.slice(i + 1).map((b) => `<path d="M${a.x} ${a.y}L${b.x} ${b.y}"/>`)).join('')
    const purse = (x: number, y: number) => `<g transform="translate(${x} ${y}) scale(${r / 15})"><rect x="-30" y="-20" width="60" height="42" rx="9" fill="#0b3c49"/><path d="M-30-8h60" stroke="#1f7f86" stroke-width="5"/><rect x="8" y="-3" width="24" height="14" rx="7" fill="#7fd0c9"/><circle cx="17" cy="4" r="3.5" fill="#0b3c49"/></g>`
    svg.innerHTML = `
      <defs><linearGradient id="depth" x2="0" y2="1"><stop stop-color="#1f7f86"/><stop offset=".45" stop-color="#0b3c49"/><stop offset="1" stop-color="#072a33"/></linearGradient></defs>
      <path class="back" fill="#7fd0c9"/><path class="front" fill="url(#depth)"/>
      <g fill="none" stroke="#ffd23f" stroke-width="3" stroke-dasharray="1 11" stroke-linecap="round"><path d="${down}"/><path d="${up}"/></g>
      <g stroke="#7fd0c9" stroke-opacity=".28" stroke-width="2">${links}</g>
      ${people.map((p) => `<circle class="person" cx="${p.x}" cy="${p.y}" r="${r * 1.35}" fill="#7fd0c9"/>`).join('')}
      ${purse(wallet.x, wallet.y)}${purse(home.x, h * 0.17)}
      ${coin(r)}${coin(r * 0.8)}${coin(r)}`
    const back = svg.querySelector('.back')!
    const front = svg.querySelector('.front')!
    const dots = svg.querySelectorAll('.person')
    const [diving, hopping, rising] = svg.querySelectorAll('.coin')
    const [downPath, upPath] = [pathOf(down), pathOf(up)]
    const [downLength, upLength] = [downPath.getTotalLength(), upPath.getTotalLength()]
    const arcs = hops.map(([a, b]) => pathOf(arc(people[a]!, people[b]!)))
    const arcLengths = arcs.map((p) => p.getTotalLength())
    return (time) => {
      back.setAttribute('d', sea(wave(top - 10, 9, time * 0.5)))
      front.setAttribute('d', sea(wave(top, 8, 2 - time * 0.7)))
      move(diving!, downPath, downLength, (time % 9) / 9)
      move(rising!, upPath, upLength, ((time + 5) % 6) / 6)
      // In the head, a payment is over almost as soon as it starts.
      const k = Math.floor(time / 0.8) % hops.length
      const t = Math.min(1, ((time % 0.8) / 0.8) * 1.5)
      move(hopping!, arcs[k]!, arcLengths[k]!, t)
      dots.forEach((d, i) => d.setAttribute('fill', t === 1 && i === hops[k]![1] ? '#f1f7f6' : '#7fd0c9'))
    }
  })
}
