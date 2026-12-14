import { describe, it, expect } from 'vitest'
import { layoutOverlaps, getDayRange } from '@/lib/calendarUtils'
import { addDaysToDateKey } from '@/lib/timezone'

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
  // The zone-aware behaviour lives in tests/unit/calendarWindow.test.ts, which
  // stubs a display zone deliberately different from the runner's. Here we only
  // pin the shape: a day is a date key, and the window is half-open.
  it('spans one clinic midnight up to, but not including, the next', () => {
    const { start, end } = getDayRange('2026-12-14')
    expect(end.getTime()).toBeGreaterThan(start.getTime())
    expect(end.getTime() - start.getTime()).toBe(24 * 60 * 60 * 1000)
  })

  it('steps a day at a time across a month and a year boundary', () => {
    expect(addDaysToDateKey('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDaysToDateKey('2027-01-01', -1)).toBe('2026-12-31')
  })
})
