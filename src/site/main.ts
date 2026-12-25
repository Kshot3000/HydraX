import '@fontsource-variable/geist'
import { renderSVG } from 'uqr'
import './styles.css'
import { startDemo } from './demo'
import { startLines } from './lines'
import { startSafety } from './safety'
import { startSplit } from './split'

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!

startDemo($('#demo'))
startSplit()
startSafety()
// Behind the phone at the top, and across the whole width at the end.
startLines($<HTMLCanvasElement>('#art'), () => {
  const phone = $('.phone')
  const [x, top, height, width] = [phone.offsetLeft + phone.offsetWidth / 2, phone.offsetTop, phone.offsetHeight, phone.offsetWidth]
  return { x, top: top - 78, bottom: top + height, reach: width * 0.98, drop: height * 0.5 }
})
startLines($<HTMLCanvasElement>('#end-art'), (w, h) => ({ x: w / 2, top: h * 0.42, bottom: h + 40, reach: w * 0.62, drop: h * 0.2 }))
$('#code').innerHTML = renderSVG('https://github.com/Kshot3000/HydraX', { border: 1 })

$('#copy').addEventListener('click', async (e) => {
  const button = e.currentTarget as HTMLButtonElement
  const copied = await navigator.clipboard.writeText($('#commands').textContent!).then(() => true, () => false)
  button.textContent = copied ? 'Copied' : 'Copy failed'
  setTimeout(() => (button.textContent = 'Copy'), 2000)
})
