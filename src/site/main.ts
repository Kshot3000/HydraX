import '@fontsource-variable/figtree'
import { renderSVG } from 'uqr'
import './styles.css'
import { startDemo } from './demo'
import { startRibbon } from './ribbon'
import { startSafety } from './safety'
import { startSplit } from './split'

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!

startDemo($('#demo'))
startSplit()
startSafety()
startRibbon($<HTMLCanvasElement>('#art'))
$('#code').innerHTML = renderSVG('https://github.com/Kshot3000/HydraX', { border: 1 })

$('#copy').addEventListener('click', async (e) => {
  const button = e.currentTarget as HTMLButtonElement
  const copied = await navigator.clipboard.writeText($('#commands').textContent!).then(() => true, () => false)
  button.textContent = copied ? 'Copied' : 'Copy failed'
  setTimeout(() => (button.textContent = 'Copy'), 2000)
})
