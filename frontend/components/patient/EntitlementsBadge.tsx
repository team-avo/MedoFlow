'use client'

import React, { useEffect, useId, useRef, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import type { PatientEntitlements } from '@/lib/patientApi'
import { cn } from '@/lib/utils'

/**
 * F6 (H11): the patient's entitlements used to be a full rail panel competing
 * with clinical content. It is now a badge beside the patient's name that opens
 * a panel on demand.
 *
 * The panel is hand-rolled rather than built on a popover primitive: this repo
 * has no popover or tooltip in components/ui and does not depend on
 * @radix-ui/react-popover. It follows the same shape as the hand-rolled
 * alertdialog card in components/consultation/JitsiVideoCall.tsx.
 */
export interface EntitlementsBadgeProps {
  entitlements: PatientEntitlements | null | undefined
  /** Set on a dark background (the appointment hero) to invert the badge. */
  onDark?: boolean
  className?: string
}

export function EntitlementsBadge({ entitlements, onDark, className }: EntitlementsBadgeProps) {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const wrapRef = useRef<HTMLDivElement | null>(null)

  // Escape closes, and so does a click anywhere outside. Both listeners are
  // only attached while the panel is open, so a closed badge costs nothing.
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('touchstart', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('touchstart', onPointerDown)
    }
  }, [open])

  if (!entitlements) return null

  const membership = entitlements.activeMembershipBenefit
  const packages = entitlements.packages ?? []
  // Nothing to show at all: a badge reading "no benefits" is noise.
  if (!membership && packages.length === 0) return null

  const label = membership
    ? membership.membershipName
    : `${packages.length} package${packages.length === 1 ? '' : 's'}`

  return (
    <div ref={wrapRef} className={cn('relative inline-block', className)}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={panelId}
        data-testid="entitlements-badge"
        className={cn(
          'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors',
          onDark
            ? 'border-white/25 bg-white/10 text-white hover:bg-white/20'
            : 'border-[#0D9488]/20 bg-[#F0FDFA] text-[#0F766E] hover:bg-[#CCFBF1]'
        )}
      >
        <ShieldCheck className="h-3.5 w-3.5" />
        {label}
      </button>

      {open && (
        <div
          id={panelId}
          role="group"
          aria-label="Patient entitlements"
          data-testid="entitlements-panel"
          className="absolute left-0 top-full z-50 mt-2 w-72 space-y-4 rounded-2xl border border-[#E5E7EB] bg-white p-4 text-left shadow-xl"
        >
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-400">
            Patient Entitlements
          </p>

          {membership ? (
            <div className="rounded-2xl border border-[#0D9488]/20 bg-gradient-to-r from-[#F0FDFA] to-white p-4">
              <p className="text-sm font-bold text-slate-900">{membership.membershipName}</p>
              <span className="mt-1.5 inline-flex items-center rounded-full bg-[#0D9488] px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
                {Number(membership.serviceDiscountPercent)}% off services
              </span>
            </div>
          ) : (
            <p className="text-xs italic text-slate-400">No active membership.</p>
          )}

          <div className="space-y-2">
            <p className="text-[10px] font-bold uppercase tracking-[0.15em] text-slate-400">
              Wellness Packages
            </p>
            {packages.length === 0 ? (
              <p className="text-xs italic text-slate-400">No pre-paid packages.</p>
            ) : (
              packages.map((pkg) => (
                <div
                  key={pkg.id}
                  className="flex items-center justify-between rounded-xl bg-white p-3 text-xs font-medium text-slate-700 shadow-[0_1px_2px_rgba(0,0,0,0.03)] ring-1 ring-slate-100"
                >
                  <span className="truncate">{pkg.package.name}</span>
                  <span className="rounded-full bg-[#F0FDFA] px-2 py-0.5 text-[10px] font-black text-[#0F766E]">
                    {pkg.remainingSessions ?? Math.max(pkg.totalSessions - pkg.usedSessions, 0)}{' '}
                    LEFT
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  )
}
