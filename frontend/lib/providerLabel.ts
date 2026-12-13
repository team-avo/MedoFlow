/**
 * How a clinician is named in the UI, in one place.
 *
 * "Dr. Lastname" / "Unassigned" was written out separately on the calendar
 * grid, the Today card and the appointments list, so the three could drift --
 * and did, with the card rendering an unlabelled grey "Unassigned" where the
 * grid said nothing at all. Every surface now reads the same words from here.
 */
export interface NamedProvider {
  firstName: string
  lastName: string
}

export const providerLabel = (provider: NamedProvider | null | undefined): string =>
  provider ? `Dr. ${provider.lastName}` : 'Unassigned'
