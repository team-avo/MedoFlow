/**
 * US timezones only (IANA). Used for location and clinic setup.
 * All appointments/meets are online; timezone defines when slots are shown.
 */
export const US_TIMEZONES = [
  { value: 'America/New_York', label: 'Eastern (ET)' },
  { value: 'America/Chicago', label: 'Central (CT)' },
  { value: 'America/Denver', label: 'Mountain (MT)' },
  { value: 'America/Phoenix', label: 'Arizona (no DST)' },
  { value: 'America/Los_Angeles', label: 'Pacific (PT)' },
  { value: 'America/Anchorage', label: 'Alaska (AKT)' },
  { value: 'Pacific/Honolulu', label: 'Hawaii (HT)' },
] as const

export const US_TIMEZONE_VALUES = US_TIMEZONES.map((t) => t.value)

export const DEFAULT_US_TIMEZONE = 'America/New_York'

/**
 * The zones a staff member may read times in: the clinic's own first, then
 * the seven US zones, then the viewer's own if it is none of those.
 *
 * Shared by the header's TimeZoneSwitcher and the New appointment dialog's
 * own picker so the two lists cannot drift apart. A zone the clinic actually
 * uses must be offerable even when it is outside the list the rest of the
 * product offers, which is why the clinic's is added before the fixed seven
 * and de-duplicated rather than filtered against them.
 */
export function buildZoneOptions(
  clinicTimeZone: string | null,
  viewerZone: string
): { value: string; label: string }[] {
  const seen = new Set<string>()
  const list: { value: string; label: string }[] = []
  const add = (value: string, label: string) => {
    if (!value || seen.has(value)) return
    seen.add(value)
    list.push({ value, label })
  }
  if (clinicTimeZone) add(clinicTimeZone, `Clinic time (${clinicTimeZone})`)
  for (const tz of US_TIMEZONES) add(tz.value, tz.label)
  add(viewerZone, `Your device (${viewerZone})`)
  return list
}
