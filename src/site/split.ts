import { shareOf } from '../app/paymentLink'
import { formatAmount, parseAmount } from '../core/value'

const COLOURS = ['#ffd23f', '#0b3c49', '#3fa7a3', '#e8785a', '#7fd0c9', '#8a6fb0', '#c9a227', '#50808a']
const $ = (id: string) => document.getElementById(id)!

export function startSplit() {
  const total = $('total') as HTMLInputElement
  const fewer = $('fewer') as HTMLButtonElement
  const more = $('more') as HTMLButtonElement
  let people = 5
  const show = () => {
    $('friends').textContent = String(people)
    fewer.disabled = people <= 2
    more.disabled = people >= COLOURS.length
    let share: string | null = null
    try {
      share = formatAmount(shareOf(parseAmount(total.value), people))
    } catch {
      // Not a number yet.
    }
    $('shares').replaceChildren(
      ...COLOURS.slice(0, people).map((colour, i) => {
        const li = document.createElement('li')
        const face = document.createElement('i')
        const sum = document.createElement('b')
        face.style.setProperty('--c', colour)
        sum.textContent = share ?? '–'
        li.append(face, i ? `Friend ${i}` : 'You', sum)
        return li
      }),
    )
  }
  total.addEventListener('input', show)
  fewer.addEventListener('click', () => (people--, show()))
  more.addEventListener('click', () => (people++, show()))
  show()
}
