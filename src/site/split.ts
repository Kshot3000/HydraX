import { shareOf } from '../app/paymentLink'
import { formatAmount, parseAmount } from '../core/value'

const PEOPLE = [['You', '#e4def9', '#3f2a86'], ['Maya', '#ffd9cf', '#7a1d0c'], ['Leo', '#d5e3ff', '#12368f'], ['Sam', '#d9f3e4', '#0d5a39'], ['Ana', '#ffe9b0', '#6b4700'], ['Kofi', '#ffd6ea', '#7d1450'], ['Jun', '#d3f1f5', '#0b525c'], ['Priya', '#ececf1', '#3a3d4d']] as const
const $ = (id: string) => document.getElementById(id)!

export function startSplit() {
  const total = $('total') as HTMLInputElement
  const fewer = $('fewer') as HTMLButtonElement
  const more = $('more') as HTMLButtonElement
  let people = 4
  const show = () => {
    $('friends').textContent = String(people)
    fewer.disabled = people <= 2
    more.disabled = people >= PEOPLE.length
    let share: string | null = null
    try {
      share = formatAmount(shareOf(parseAmount(total.value), people))
    } catch {
      // Not a number yet.
    }
    $('shares').replaceChildren(
      ...PEOPLE.slice(0, people).map(([name, back, ink]) => {
        const li = document.createElement('li')
        const face = document.createElement('i')
        const sum = document.createElement('b')
        face.style.setProperty('--f', back)
        face.style.setProperty('--t', ink)
        face.textContent = name[0]!
        sum.textContent = share ?? '–'
        li.append(face, name, sum)
        return li
      }),
    )
  }
  total.addEventListener('input', show)
  fewer.addEventListener('click', () => (people--, show()))
  more.addEventListener('click', () => (people++, show()))
  show()
}
