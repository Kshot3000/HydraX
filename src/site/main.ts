import '@fontsource-variable/familjen-grotesk'
import './styles.css'
import { startDemo } from './demo'
import { drawDive, drawFan } from './drawings'
import { startSafety } from './safety'
import { startSplit } from './split'

const still = matchMedia('(prefers-reduced-motion: reduce)').matches
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!

const header = $('header')
new IntersectionObserver(([e]) => header.classList.toggle('solid', !e!.isIntersecting), { rootMargin: '-80px 0px 0px' }).observe($('.hero h1'))

startDemo()
startSplit()
startSafety()
drawFan($<SVGSVGElement>('#fan'), still)
drawDive($<SVGSVGElement>('#dive'), still)

$('#copy').addEventListener('click', async (e) => {
  const button = e.currentTarget as HTMLButtonElement
  const copied = await navigator.clipboard.writeText($('#commands').textContent!).then(() => true, () => false)
  button.textContent = copied ? 'Copied' : 'Copy failed'
  setTimeout(() => (button.textContent = 'Copy'), 2000)
})

// The words come first. The hydra loads after them, and the picture behind it stays if WebGL is missing.
async function wake() {
  const { startHydra } = await import('./hydra')
  const canvas = $<HTMLCanvasElement>('#hydra')
  const hero = $('.hero')
  const amounts = ['4.50', '12.00', '7.25', '30.00', '2.80', '18.40', '65.00']
  let n = 0
  const hydra = startHydra(canvas, {
    still,
    onArrive(x, y) {
      const tag = document.createElement('span')
      tag.className = 'arrive'
      tag.ariaHidden = 'true'
      tag.textContent = `+${amounts[n++ % amounts.length]}`
      tag.style.left = `${Math.min(hero.clientWidth - 50, Math.max(50, x))}px`
      tag.style.top = `${Math.max(120, y)}px`
      tag.addEventListener('animationend', () => tag.remove())
      if (!still) hero.append(tag)
    },
  })
  canvas.classList.add('on')
  if (still) return
  hero.addEventListener('pointermove', (e) => hydra.look((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2))
  canvas.addEventListener('click', (e) => {
    const box = canvas.getBoundingClientRect()
    hydra.payFrom(e.clientX - box.left, e.clientY - box.top)
  })
  new IntersectionObserver(([e]) => hydra.run(e!.isIntersecting)).observe(canvas)
}
wake().catch((e) => console.warn('The 3D hydra could not start', e))
