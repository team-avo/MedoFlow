type PriceLike = { toString(): string } | number | string | null | undefined

/**
 * Does a price audit have anything to record?
 *
 * Prices arrive as a Prisma.Decimal from the database and as a number or string
 * from a request body, so the obvious String(a) !== String(b) writes an audit
 * row for a change that never happened: a body sending 100.00 against a stored
 * Decimal(100) compares '100' with '100.00'. A price audit nobody can trust is
 * worse than no price audit, so compare the numbers, and treat null (cleared,
 * so inherited from somewhere else) as a value of its own rather than as 0.
 */
export const priceChanged = (oldValue: PriceLike, newValue: PriceLike): boolean => {
  const before = oldValue == null ? null : Number(oldValue.toString())
  const after = newValue == null ? null : Number(newValue.toString())
  return before !== after
}

/** A price as it is written into an audit row: a plain decimal string, or null. */
export const priceAuditValue = (value: PriceLike): string | null =>
  value == null ? null : value.toString()
