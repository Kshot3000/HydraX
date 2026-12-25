const $ = (id: string) => document.getElementById(id)!

type Mood = 'honest' | 'cheating' | 'offline'
const NEXT: Record<Mood, Mood> = { honest: 'cheating', cheating: 'offline', offline: 'honest' }
const LABEL: Record<Mood, string> = { honest: 'Honest', cheating: 'Cheating', offline: 'Offline' }

/** What the Hydra Head protocol guarantees for a given set of operators. */
export function verdict(moods: Mood[]): { kind: 'safe' | 'stuck' | 'lost'; title: string; text: string } {
  const count = (m: Mood) => moods.filter((x) => x === m).length
  const [honest, cheating, offline] = [count('honest'), count('cheating'), count('offline')]
  if (cheating && !honest)
    return offline
      ? { kind: 'lost', title: 'Your money is at risk', text: 'The cheats can’t approve new payments without the others. But they could close the head on an out-of-date balance, and nobody honest is online to object.' }
      : { kind: 'lost', title: 'They could take it', text: moods.length === 1 ? 'With a single operator, there is nobody to say no. You are trusting them completely.' : 'If every operator works together, they can approve anything, including paying themselves.' }
  if (offline)
    return { kind: 'stuck', title: 'Payments stop, your money is safe', text: 'Nothing moves without everyone’s approval. If they don’t come back, the head is closed and balances return to Cardano.' }
  if (cheating)
    return { kind: 'safe', title: 'Your money is safe', text: `${honest === 1 ? 'One honest operator is enough. They refuse' : 'The honest operators refuse'} to approve a theft, and can close the head on Cardano with the right balances. The cheats can hold up payments, but not take your money.` }
  return { kind: 'safe', title: 'Your money is safe', text: moods.length === 1 ? 'For now. But a head with one operator depends on that operator staying honest.' : 'Payments go through, and every change is approved by all of them.' }
}

const BADGE: Record<Mood, [string, string]> = {
  honest: ['var(--good)', '<path d="m19 29 7 7 12-14"/>'],
  cheating: ['var(--bad)', '<path d="m21 21 14 14M35 21 21 35"/>'],
  offline: ['#6b7280', '<path d="M20 28h16"/>'],
}
const face = (mood: Mood) => `<svg viewBox="0 0 56 56" aria-hidden="true"><circle cx="28" cy="28" r="27" fill="${BADGE[mood][0]}"/><g fill="none" stroke="var(--bg)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round">${BADGE[mood][1]}</g></svg>`

export function startSafety() {
  let moods: Mood[] = ['honest', 'cheating', 'cheating', 'cheating', 'cheating']
  const box = $('operators')
  const show = () => {
    box.style.gridTemplateColumns = `repeat(${Math.max(3, moods.length)}, minmax(0, 1fr))`
    const { kind, title, text } = verdict(moods)
    const v = $('verdict')
    v.className = kind
    v.innerHTML = `<strong>${title}</strong>${text}`
    moods.forEach((m, i) => {
      const b = box.children[i] as HTMLButtonElement
      b.innerHTML = `${face(m)}<span>${LABEL[m]}</span>`
      b.ariaLabel = `Operator ${i + 1}: ${LABEL[m]}. Change to ${LABEL[NEXT[m]].toLowerCase()}`
    })
  }
  const build = () => {
    box.replaceChildren(
      ...moods.map((_, i) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.addEventListener('click', () => {
          moods[i] = NEXT[moods[i]!]
          show()
        })
        return b
      }),
    )
    show()
  }
  document.querySelectorAll<HTMLInputElement>('[name=count]').forEach((input) =>
    input.addEventListener('change', () => {
      moods = Array.from({ length: Number(input.value) }, (_, i) => moods[i] ?? 'honest')
      build()
    }),
  )
  build()
}
