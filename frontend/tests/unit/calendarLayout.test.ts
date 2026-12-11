import { describe, it, expect } from 'vitest'
import { layoutOverlaps, getDayRange, getNextDay, getPrevDay } from '@/lib/calendarUtils'

/** Minimal shape `layoutOverlaps` works on. */
const apt = (id: string, start: string, end: string) => ({
  id,
  startTime: `2026-12-14T${start}:00.000Z`,
  endTime: `2026-12-14T${end}:00.000Z`,
})

/** lane/lanes keyed by id, so assertions read independently of output order. */
const byId = <T extends { id: string }>(laid: { item: T; lane: number; lanes: number }[]) =>
  Object.fromEntries(laid.map((l) => [l.item.id, { lane: l.lane, lanes: l.lanes }]))

describe('layoutOverlaps', () => {
  it('gives a lone appointment the whole column', () => {
    const laid = layoutOverlaps([apt('a', '09:00', '09:30')])
    expect(byId(laid)).toEqual({ a: { lane: 0, lanes: 1 } })
  })

  it('places every appointment, never dropping one (the bug this replaces)', () => {
    // Two visits in the SAME slot: the old grid used dayApts.find() and showed
    // only the first, so the second silently vanished.
    const laid = layoutOverlaps([apt('a', '09:00', '09:30'), apt('b', '09:00', '09:30')])
    expect(laid).toHaveLength(2)
    expect(byId(laid)).toEqual({ a: { lane: 0, lanes: 2 }, b: { lane: 1, lanes: 2 } })
  })

  it('nests three overlapping appointments in three lanes', () => {
    const laid = layoutOverlaps([
      apt('a', '09:00', '10:00'),
      apt('b', '09:15', '09:45'),
      apt('c', '09:30', '10:30'),
    ])
    expect(byId(laid)).toEqual({
      a: { lane: 0, lanes: 3 },
      b: { lane: 1, lanes: 3 },
      c: { lane: 2, lanes: 3 },
    })
  })

  it('keeps back-to-back appointments full width', () => {
    // 09:30 end == 09:30 start is a touch, not an overlap.
    const laid = layoutOverlaps([apt('a', '09:00', '09:30'), apt('b', '09:30', '10:00')])
    expect(byId(laid)).toEqual({ a: { lane: 0, lanes: 1 }, b: { lane: 0, lanes: 1 } })
  })

  it('reuses a freed lane later in the same cluster', () => {
    // a spans the cluster; b then c fit one after the other beside it.
    const laid = layoutOverlaps([
      apt('a', '09:00', '11:00'),
      apt('b', '09:00', '10:00'),
      apt('c', '10:00', '11:00'),
    ])
    expect(byId(laid)).toEqual({
      a: { lane: 0, lanes: 2 },
      b: { lane: 1, lanes: 2 },
      c: { lane: 1, lanes: 2 },
    })
  })

  it('separates clusters so an unrelated later visit stays full width', () => {
    const laid = layoutOverlaps([
      apt('a', '09:00', '09:30'),
      apt('b', '09:00', '09:30'),
      apt('c', '14:00', '14:30'),
    ])
    expect(byId(laid)).toEqual({
      a: { lane: 0, lanes: 2 },
      b: { lane: 1, lanes: 2 },
      c: { lane: 0, lanes: 1 },
    })
  })

  it('is order-independent', () => {
    const items = [apt('a', '09:00', '10:00'), apt('b', '09:15', '09:45')]
    expect(byId(layoutOverlaps(items))).toEqual(byId(layoutOverlaps([...items].reverse())))
  })

  it('handles an empty day and a zero-length visit', () => {
    expect(layoutOverlaps([])).toEqual([])
    const laid = layoutOverlaps([apt('a', '09:00', '09:00')])
    expect(byId(laid)).toEqual({ a: { lane: 0, lanes: 1 } })
  })

  it('does not mutate its input', () => {
    const items = [apt('b', '10:00', '10:30'), apt('a', '09:00', '09:30')]
    layoutOverlaps(items)
    expect(items.map((i) => i.id)).toEqual(['b', 'a'])
  })
})

describe('getDayRange', () => {
  it('spans one local midnight to the next', () => {
    const { start, end } = getDayRange(new Date(2026, 11, 14, 15, 30))
    expect(start.getHours()).toBe(0)
    expect(start.getMinutes()).toBe(0)
    expect(end.getTime() - start.getTime()).toBe(24 * 60 * 60 * 1000)
    expect(start.getDate()).toBe(14)
    expect(end.getDate()).toBe(15)
  })

  it('does not mutate the date it is given', () => {
    const d = new Date(2026, 11, 14, 15, 30)
    getDayRange(d)
    expect(d.getHours()).toBe(15)
  })

  it('steps a day at a time across a month boundary', () => {
    expect(getNextDay(new Date(2026, 11, 31, 9, 0)).getMonth()).toBe(0)
    expect(getPrevDay(new Date(2027, 0, 1, 9, 0)).getMonth()).toBe(11)
  })
})
