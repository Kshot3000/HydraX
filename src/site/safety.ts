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

// Each operator is one of the hydra's heads: a neck of stacked coins.
function face(mood: Mood, i: number) {
  const skin = mood === 'honest' ? ['#0b3c49', '#1f7f86'] : mood === 'cheating' ? ['#8f2217', '#d4553f'] : ['#5b8f92', '#94bdbb']
  const droop = mood === 'offline'
  const lean = i % 2 ? 1 : -1
  let coins = ''
  for (let k = 0; k < 15; k++) {
    const t = k / 14
    const x = 60 + lean * Math.sin(t * Math.PI) * 13
    const y = 206 - t * (droop ? 92 : 128)
    coins += `<ellipse cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" rx="${(29 - t * 9).toFixed(1)}" ry="8" fill="${skin[k % 2]}"/>`
  }
  const y = droop ? 96 : 58
  const eye = droop
    ? `<path d="M36 ${y}h14M70 ${y}h14" stroke="#0b3c49" stroke-width="5" stroke-linecap="round"/>`
    : `<circle cx="43" cy="${y}" r="8" fill="#ffd23f"/><circle cx="77" cy="${y}" r="8" fill="#ffd23f"/><path d="M43 ${y - 6}v12M77 ${y - 6}v12" stroke="#072a33" stroke-width="4" stroke-linecap="round"/>${mood === 'cheating' ? `<path d="m30 ${y - 17} 22 9M90 ${y - 17}l-22 9" stroke="#4d0f08" stroke-width="6" stroke-linecap="round"/>` : ''}`
  return `<svg viewBox="0 0 120 214" aria-hidden="true">${coins}
    <path d="M30 ${y - 14}q-16-12-14-34 12 16 28 20zM90 ${y - 14}q16-12 14-34-12 16-28 20z" fill="${skin[0]}"/>
    <path d="M60 ${y - 34}c30 0 43 16 42 38-1 26-20 48-42 48s-41-22-42-48c-1-22 12-38 42-38z" fill="${skin[0]}"/>
    <path d="M60 ${y - 34}c30 0 43 16 42 38-9-14-24-20-42-20s-33 6-42 20c-1-22 12-38 42-38z" fill="${skin[1]}"/>
    ${eye}<path d="M52 ${y + 30}v5M68 ${y + 30}v5" stroke="${skin[1]}" stroke-width="5" stroke-linecap="round"/></svg>`
}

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
      b.innerHTML = `${face(m, i)}<span>${LABEL[m]}</span>`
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
