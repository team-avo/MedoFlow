import * as paymentService from '../services/paymentService'
import * as waitlistService from '../services/waitlistService'
import * as slotHoldService from '../services/slotHoldService'
import * as notificationService from '../services/notificationService'
import * as breakGlassService from '../services/breakGlassService'
import * as fileService from '../services/fileService'
import { purgeExpiredAuditLogs } from '../services/auditService'
import { sendStartingSoonReminders } from '../services/providerReminderService'
import { sendPreVisitIntakes } from '../services/preVisitIntakeService'
import { sendDuePaymentLinks } from '../services/paymentLinkService'
import { syncClinicGroups } from '../services/usageAnalytics/usageAnalytics'
import { logError } from '../utils/errorLogger'
import { withTenantBypass } from '../config/tenantContext'
import { recheckDomains } from '../site/services/domainService'
import { refreshAllExternalBusy } from '../services/googleCalendarService'

const INTERVAL_MS = 5 * 60 * 1000
const MINUTE_MS = 60 * 1000
const DAILY_MS = 24 * 60 * 60 * 1000

/**
 * Cron iterates across tenants by design (clean up expired holds across the
 * whole platform). Wrap the whole tick in a named bypass so the Prisma
 * tenant guard permits the cross-tenant queries these services issue.
 *
 * Each individual service still operates on rows it owns (filters by
 * status/expiresAt, not clinicId), which is the correct semantics for a
 * janitorial sweep. The bypass label `cron:expiry-sweep` is the audit
 * trail for these queries.
 */
export const startCronJobs = (): void => {
  setInterval(() => {
    void withTenantBypass('cron:expiry-sweep', async () => {
      try {
        const [paymentCount, waitlistCount, slotHoldCount, reminderCount] = await Promise.all([
          paymentService.releaseExpiredPendingPayments(),
          waitlistService.expireWaitlistOffers(),
          slotHoldService.expireSlotHolds(),
          notificationService.sendAppointmentReminders(),
          breakGlassService.expireBreakGlassGrants(),
        ])
        // B3.1: retire presigned uploads that were never completed.
        const staleUploads = await fileService.sweepStalePendingUploads()
        if (staleUploads > 0) {
          process.stderr.write(`[Cron] Retired ${staleUploads} incomplete file uploads.
`)
        }
        if (paymentCount > 0 || waitlistCount > 0 || slotHoldCount > 0 || reminderCount > 0) {
          process.stderr.write(
            `[Cron] Expired: ${paymentCount} payments, ${waitlistCount} waitlist offers, ${slotHoldCount} slot holds. Sent: ${reminderCount} reminders.\n`
          )
        }
      } catch (err) {
        logError(err, { job: 'payment-waitlist-slot-hold-reminder-expiry' })
      }
    })
  }, INTERVAL_MS)

  // CTO-30: "your appointment starts soon" for providers, checked every minute.
  setInterval(() => {
    void withTenantBypass('cron:starting-soon', async () => {
      try {
        const created = await sendStartingSoonReminders()
        if (created > 0) process.stderr.write(`[Cron] Starting-soon reminders: ${created}.\n`)
      } catch (err) {
        logError(err, { job: 'starting-soon-reminders' })
      }
    })
  }, MINUTE_MS)

  // F1: each doctor's intake form, texted to returning patients before a visit.
  setInterval(() => {
    void withTenantBypass('cron:pre-visit-intake', async () => {
      try {
        const sent = await sendPreVisitIntakes()
        if (sent > 0) process.stderr.write(`[Cron] Pre-visit forms sent: ${sent}.\n`)
      } catch (err) {
        logError(err, { job: 'pre-visit-intake' })
      }
    })
  }, MINUTE_MS)

  // F11: the payment link for a booked visit, for clinics that take payment
  // before the visit and chose to send it a set number of hours ahead. A
  // setInterval like every other time-based sweep here; the only queue in this
  // codebase is for long audio work.
  setInterval(() => {
    void withTenantBypass('cron:payment-link', async () => {
      try {
        const sent = await sendDuePaymentLinks()
        if (sent > 0) process.stderr.write(`[Cron] Payment links sent: ${sent}.\n`)
      } catch (err) {
        logError(err, { job: 'payment-link' })
      }
    })
  }, MINUTE_MS)

  // CTO-38: clinic custom domains still connecting move on without anyone
  // watching the screen; live ones are re-checked daily for DNS drift.
  const domainTick = (live: boolean) =>
    void withTenantBypass('cron:domain-recheck', async () => {
      try {
        const changed = await recheckDomains({ live })
        if (changed > 0) process.stderr.write(`[Cron] Custom domains changed stage: ${changed}.\n`)
      } catch (err) {
        logError(err, { job: live ? 'domain-drift-check' : 'domain-recheck' })
      }
    })
  setInterval(() => domainTick(false), INTERVAL_MS)
  setInterval(() => domainTick(true), DAILY_MS)

  // CTO-37: pull connected doctors' Google busy windows so the times they are
  // committed elsewhere stop being bookable. Cached on purpose: nothing on the
  // booking path may wait on Google.
  setInterval(() => {
    void withTenantBypass('cron:google-busy', async () => {
      try {
        const refreshed = await refreshAllExternalBusy()
        if (refreshed > 0) process.stderr.write(`[Cron] Google calendars synced: ${refreshed}.\n`)
      } catch (err) {
        logError(err, { job: 'google-busy-refresh' })
      }
    })
  }, INTERVAL_MS)

  // Audit retention (B0.3.6): delete rows older than AUDIT_RETENTION_YEARS
  // (≥ 6). Runs over AUDIT_PURGE_DATABASE_URL; skipped when unset.
  setInterval(() => {
    purgeExpiredAuditLogs()
      .then((deleted) => {
        if (deleted)
          process.stderr.write(`[Cron] Audit retention purge removed ${deleted} rows.
`)
      })
      .catch((err) => logError(err, { job: 'audit-retention-purge' }))
  }, DAILY_MS)

  // CTO-39: refresh PostHog clinic-group facts (plan, status, set-up
  // progress) once shortly after boot, then daily. No-op when analytics is off.
  const syncGroups = () => {
    syncClinicGroups()
      .then((n) => {
        if (n) process.stderr.write(`[Cron] Usage analytics: refreshed ${n} clinic groups.\n`)
      })
      .catch((err) => logError(err, { job: 'usage-group-sync' }))
  }
  setTimeout(syncGroups, MINUTE_MS).unref()
  setInterval(syncGroups, DAILY_MS)
}
