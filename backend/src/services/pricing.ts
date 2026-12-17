import type { Prisma } from '@prisma/client'

/**
 * F19: what a visit costs before memberships and packages are applied.
 *
 * A clinic may price a follow-up below a first visit, and a clinician may set
 * their own follow-up rate on top of that. Four values can speak to one visit,
 * so the order they are consulted in is the whole feature:
 *
 *   followUpPriceOverride  this clinician's follow-up rate
 *   service.followUpPrice  the clinic's follow-up rate
 *   priceOverride          this clinician's standard rate
 *   service.defaultPrice   the clinic's standard rate
 *
 * The first three are nullable, and null means "nobody decided, ask the next
 * rule". Every check is `!= null` rather than truthy, because a stored 0 is a
 * real decision (this clinician sees follow-ups for nothing) and must not fall
 * through to a rule that would charge for it.
 *
 * The contested row, decided with the clinic: a clinician on a 200 personal
 * rate, at a clinic that sets a 60 follow-up price, charges 60. The clinic's
 * follow-up price wins over a personal standard rate, because the alternative
 * is that the feature silently does nothing for exactly the clinicians who
 * have custom rates. A clinician who wants their own follow-up rate sets
 * followUpPriceOverride, which is what that column is for.
 *
 * Nothing here knows how a follow-up is recognised. That is one line at the
 * call site, so it can be switched to Appointment.visitType when F18 lands.
 */
export interface VisitPriceInputs {
  /** The clinician's standard rate for this service, if they have one. */
  priceOverride: Prisma.Decimal | null
  /** The clinician's follow-up rate for this service, if they have one. */
  followUpPriceOverride: Prisma.Decimal | null
  service: {
    defaultPrice: Prisma.Decimal
    followUpPrice: Prisma.Decimal | null
  }
}

export const resolveVisitPrice = (
  assignment: VisitPriceInputs,
  options: { followUp: boolean }
): Prisma.Decimal => {
  if (options.followUp) {
    if (assignment.followUpPriceOverride != null) {
      return assignment.followUpPriceOverride
    }
    if (assignment.service.followUpPrice != null) {
      return assignment.service.followUpPrice
    }
  }
  return assignment.priceOverride ?? assignment.service.defaultPrice
}
