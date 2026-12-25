import { expect, test } from 'vitest'
import { verdict } from '../src/site/safety'

test('the website says money is safe exactly while an honest operator is around', () => {
  expect(verdict(['honest', 'honest', 'honest']).kind).toBe('safe')
  expect(verdict(['honest', 'cheating', 'cheating']).kind).toBe('safe')
  expect(verdict(['cheating', 'cheating', 'cheating']).kind).toBe('lost')
  expect(verdict(['cheating']).kind).toBe('lost')
  expect(verdict(['honest', 'offline', 'cheating']).kind).toBe('stuck')
  expect(verdict(['offline', 'cheating', 'cheating']).kind).toBe('lost')
})
