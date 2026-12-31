import { expect, test } from 'vitest'
import { readItems, readStores, readTable, readTax } from '../src/core/shopLists'

test('a spreadsheet can use commas, semicolons or tabs, and quotes', () => {
  expect(readTable('\uFEFFa,"b, ""c""",d\r\n\r\n1,"two\nlines",3')).toEqual([['a', 'b, "c"', 'd'], ['1', 'two\nlines', '3']])
  expect(readTable('a;b\n1;2')).toEqual([['a', 'b'], ['1', '2']])
  expect(readTable('a\tb, c')).toEqual([['a', 'b, c']])
})

test('items are read with or without a line of titles', () => {
  const items = [
    { code: '4011', name: 'Bananas', price: 1_250_000n, group: 'Produce', untaxed: true },
    { code: '0800', name: 'Soap', price: 4_100_000n },
  ]
  const rows = '4011,Bananas,1.25,Produce,yes\n0800,Soap,$4.10'
  expect(readItems(rows)).toEqual(items)
  expect(readItems(`code,name,price,group,untaxed\n${rows}`)).toEqual(items)
  expect(() => readItems('code,name,price\n1,A,2.00\n1,B,3.00')).toThrow('Line 3: the code 1 is there twice')
  expect(() => readItems('1,A,2.00\n2,B,free9')).toThrow('Line 2: write the price')
  expect(() => readItems('1,,2.00')).toThrow('Line 1: an item needs')
})

test('stores are read with their sales tax and registers', () => {
  expect(readStores('number,name,tax,registers\n001,Harbor Street,8.875%,6\n002,Old Mill,,')).toEqual([
    { id: '001', name: 'Harbor Street', tax: 8875, registers: 6 },
    { id: '002', name: 'Old Mill', tax: 0, registers: 1 },
  ])
  expect(() => readStores('1,A,8,0')).toThrow('Line 1: a store has 1 to 500 registers')
  expect(() => readStores('1,A,8,2\n1,B,8,2')).toThrow('Line 2: store 1 is there twice')
  expect(() => readTax('80')).toThrow('in percent')
  expect(readTax('4.5 %')).toBe(4500)
})
