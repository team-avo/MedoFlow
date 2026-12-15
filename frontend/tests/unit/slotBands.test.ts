/**
 * P0c: grouping a day's open times into Morning / Afternoon / Evening.
 *
 * The boundaries are presentation, but the ZONE they are read in is not: a
 * slot has to land in the band a reader of that clinic's clock would expect,
 * not the band the test machine's clock would put it in.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { groupSlotsByPartOfDay } from '@/components/ui-system/SlotPicker'
import type { TimeSlot } from '@/lib/types/booking'

const slot = (start: string): TimeSlot => ({
  providerId: 'p1',
  locationId: 'loc-1',
  serviceId: 's1',
  timezone: 'UTC',
  start,
  end: new Date(new Date(start).getTime() + 30 * 60_000).toISOString(),
})

const labels = (slots: TimeSlot[]) => groupSlotsByPartOfDay(slots).map((b) => b.label)

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('groupSlotsByPartOfDay', () => {
  it('cuts the day at noon and at 5pm', () => {
    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'UTC')
    const bands = groupSlotsByPartOfDay([
      slot('2026-12-16T11:59:00.000Z'),
      slot('2026-12-16T12:00:00.000Z'),
      slot('2026-12-16T16:59:00.000Z'),
      slot('2026-12-16T17:00:00.000Z'),
    ])
    expect(bands.map((b) => b.label)).toEqual(['Morning', 'Afternoon', 'Evening'])
    expect(bands[0]!.slots.map((s) => s.start)).toEqual(['2026-12-16T11:59:00.000Z'])
    expect(bands[1]!.slots.map((s) => s.start)).toEqual([
      '2026-12-16T12:00:00.000Z',
      '2026-12-16T16:59:00.000Z',
    ])
    expect(bands[2]!.slots.map((s) => s.start)).toEqual(['2026-12-16T17:00:00.000Z'])
  })

  it('omits a band with nothing in it rather than showing a bare heading', () => {
    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'UTC')
    expect(labels([slot('2026-12-16T09:00:00.000Z')])).toEqual(['Morning'])
    expect(labels([slot('2026-12-16T19:00:00.000Z')])).toEqual(['Evening'])
    expect(labels([slot('2026-12-16T09:00:00.000Z'), slot('2026-12-16T19:00:00.000Z')])).toEqual([
      'Morning',
      'Evening',
    ])
    expect(labels([])).toEqual([])
  })

  it('reads the hour in the display zone, not the machine zone', () => {
    // One instant, two readings: 19:00 in New York is 00:30 the next morning in
    // Kolkata. Seen from the clinic it is an evening slot; seen from India it
    // is an early-morning one, and the band has to follow the reader.
    const evening = slot('2026-12-16T19:00:00.000Z')

    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'UTC')
    expect(labels([evening])).toEqual(['Evening'])

    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'Asia/Kolkata')
    expect(labels([evening])).toEqual(['Morning'])

    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'America/Los_Angeles')
    expect(labels([evening])).toEqual(['Morning'])
  })

  it('keeps the server order within a band', () => {
    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'UTC')
    const starts = [
      '2026-12-16T09:00:00.000Z',
      '2026-12-16T09:30:00.000Z',
      '2026-12-16T10:00:00.000Z',
    ]
    const bands = groupSlotsByPartOfDay(starts.map(slot))
    expect(bands[0]!.slots.map((s) => s.start)).toEqual(starts)
  })

  it('keeps two clinicians offering the same time as two slots', () => {
    vi.stubEnv('NEXT_PUBLIC_DISPLAY_TIMEZONE', 'UTC')
    const at = '2026-12-16T09:00:00.000Z'
    const bands = groupSlotsByPartOfDay([
      { ...slot(at), providerId: 'p1' },
      { ...slot(at), providerId: 'p2' },
    ])
    expect(bands[0]!.slots).toHaveLength(2)
  })
})
