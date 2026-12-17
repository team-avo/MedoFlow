'use client'

/**
 * AppTable: tabular data with optional mobile card rendering.
 *
 * Two modes:
 *  • Default (`mobileCardMode` omitted): renders a <table> with horizontal
 *    scroll on narrow viewports. Matches every current caller's expectation,
 *    so this is 100% backward-compatible.
 *  • `mobileCardMode`, on <md screens, rows render as stacked cards with
 *    label/value pairs. Optionally mark one column as `mobilePrimary` to
 *    show it as the card's title. Use this for data-dense admin tables
 *    (audit, invoices, patients, commissions) so they stay legible on phones.
 *
 * `onRowClick` (F17) existed here from the start and no caller ever used it.
 * Wiring it up for the appointments list turned up three things it could not
 * do, all fixed here so every one of the 13 call sites gets them:
 *
 *  - the desktop <tr> had a click handler and nothing else: no role, no
 *    tabIndex, no key handler. The row was reachable with a mouse only, while
 *    the mobile card branch was keyboard-operable. A table whose rows are the
 *    only route to the detail view cannot be mouse-only;
 *  - a click on a button or link inside a row also fired the row handler, so
 *    "Cancel series" both cancelled and navigated away;
 *  - the mobile card wrapped the whole card in a <button>, so a row holding
 *    any control of its own nested a button inside a button. React renders
 *    it, the browser does not honour it, and the inner control stops being
 *    reachable. It is a div with button semantics now.
 */

import * as React from 'react'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { AppEmptyState } from './AppEmptyState'
import { cn } from '@/lib/utils'

export interface AppTableColumn<T> {
  key: string
  header: string
  render: (item: T) => React.ReactNode
  className?: string
  /** Shorter label for mobile card rows (defaults to `header`). */
  mobileLabel?: string
  /** Mark one column as the card "title" on mobile. Only the first wins. */
  mobilePrimary?: boolean
  /** Hide this column entirely in mobile card mode. */
  mobileHidden?: boolean
  /**
   * Let this column's text wrap (notes, descriptions). Off by default: cells
   * stay on one line and the table scrolls sideways instead of squeezing
   * names, dates and badges onto two lines.
   */
  wrap?: boolean
}

export interface AppTableProps<T> {
  columns: AppTableColumn<T>[]
  data: T[]
  keyExtractor: (item: T) => string
  emptyTitle?: string
  emptyDescription?: string
  emptyActionLabel?: string
  onEmptyAction?: () => void
  className?: string
  /** Opt into stacked cards on <md viewports. Off by default. */
  mobileCardMode?: boolean
  /** Row click (both modes). Makes the row/card interactive + keyboard-accessible. */
  onRowClick?: (item: T) => void
  /**
   * What activating the row does, for a screen reader: "Open Ada Lovelace's
   * visit". Required in spirit whenever `onRowClick` is set, and the reason
   * is worth stating, because getting it wrong is invisible on screen.
   *
   * A clickable row must NOT be `role="button"`. Two things break when it is.
   * Inside a table it replaces the row semantics, so a screen reader loses
   * the grid and the column headers go with it. And a button's accessible
   * name is computed from its contents, so the row's name becomes every
   * cell's text run together: the patient, the date, the service, the status
   * and the labels of every control in the actions column. That name is
   * unusable read aloud, and it makes every by-name query ambiguous, because
   * the row then answers to the name of each button inside it.
   *
   * So the row stays a row, takes focus, and says what it does through this
   * label.
   */
  rowLabel?: (item: T) => string
}

/**
 * True when the event came from something that handles its own clicks. A row
 * handler must not fire on top of a button, a link or a form control inside
 * the row.
 */
function fromInteractiveChild(target: EventTarget | null, row: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  const interactive = target.closest(
    'a,button,input,select,textarea,label,[role="button"],[role="dialog"]'
  )
  // A clickable mobile card carries role="button" itself, so it matches the
  // selector above. Matching the row is not "a control inside the row".
  return !!interactive && interactive !== row
}

export function AppTable<T>({
  columns,
  data,
  keyExtractor,
  emptyTitle = 'No data yet',
  emptyDescription,
  emptyActionLabel,
  onEmptyAction,
  className,
  mobileCardMode = false,
  onRowClick,
  rowLabel,
}: AppTableProps<T>) {
  const showEmpty = data.length === 0
  const tableShell = (
    <div
      className={cn(
        'w-full overflow-x-auto rounded-2xl border border-slate-100',
        mobileCardMode && 'hidden md:block',
        className
      )}
    >
      <Table className="min-w-max">
        <TableHeader>
          <TableRow className="border-b border-slate-100 hover:bg-transparent">
            {columns.map((col) => (
              <TableHead
                key={col.key}
                className={cn(
                  'h-12 whitespace-nowrap px-4 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground',
                  col.className
                )}
              >
                {col.header}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {showEmpty ? (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={columns.length} className="h-48 p-0 align-top">
                <AppEmptyState
                  title={emptyTitle}
                  description={emptyDescription}
                  actionLabel={emptyActionLabel}
                  onAction={onEmptyAction}
                />
              </TableCell>
            </TableRow>
          ) : (
            data.map((item) => (
              <TableRow
                key={keyExtractor(item)}
                {...(onRowClick
                  ? {
                      tabIndex: 0,
                      'aria-label': rowLabel?.(item),
                      onClick: (event: React.MouseEvent<HTMLTableRowElement>) => {
                        if (fromInteractiveChild(event.target, event.currentTarget)) return
                        onRowClick(item)
                      },
                      onKeyDown: (event: React.KeyboardEvent<HTMLTableRowElement>) => {
                        if (event.key !== 'Enter' && event.key !== ' ') return
                        if (fromInteractiveChild(event.target, event.currentTarget)) return
                        // Space scrolls the page otherwise, which on a long
                        // list looks like the row did nothing.
                        event.preventDefault()
                        onRowClick(item)
                      },
                    }
                  : {})}
                className={cn(
                  'border-b border-slate-100 text-sm transition-colors hover:bg-subtle',
                  onRowClick &&
                    'cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40'
                )}
              >
                {columns.map((col) => (
                  <TableCell
                    key={col.key}
                    className={cn(
                      'px-4 py-3 text-sm text-foreground',
                      col.wrap ? 'min-w-[12rem] max-w-md whitespace-normal' : 'whitespace-nowrap',
                      col.className
                    )}
                  >
                    {col.render(item)}
                  </TableCell>
                ))}
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </div>
  )

  if (!mobileCardMode) return tableShell

  // Mobile card list (rendered alongside; sibling .hidden md:block above
  // ensures only one is visible at a time).
  const primaryKey = columns.find((c) => c.mobilePrimary)?.key
  const visibleCols = columns.filter((c) => !c.mobileHidden)

  return (
    <>
      {tableShell}
      <div className={cn('space-y-3 md:hidden', className)}>
        {showEmpty ? (
          <div className="rounded-2xl border border-slate-100 bg-white">
            <AppEmptyState
              title={emptyTitle}
              description={emptyDescription}
              actionLabel={emptyActionLabel}
              onAction={onEmptyAction}
            />
          </div>
        ) : (
          data.map((item) => {
            const primary = primaryKey ? columns.find((c) => c.key === primaryKey) : null
            const rest = visibleCols.filter((c) => c.key !== primaryKey)
            const interactive = Boolean(onRowClick)

            const cardContent = (
              <>
                {primary && (
                  <div className="mb-3 text-[15px] font-medium text-foreground">
                    {primary.render(item)}
                  </div>
                )}
                <dl className="space-y-2">
                  {rest.map((col) => (
                    <div
                      key={col.key}
                      className="flex items-start justify-between gap-3 text-[13px]"
                    >
                      <dt className="shrink-0 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                        {col.mobileLabel ?? col.header}
                      </dt>
                      <dd className="min-w-0 flex-1 text-right text-foreground">
                        {col.render(item)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </>
            )

            const base = 'rounded-2xl border border-slate-100 bg-white p-4 transition-colors'

            return interactive ? (
              <div
                key={keyExtractor(item)}
                role="button"
                aria-label={rowLabel?.(item)}
                tabIndex={0}
                onClick={(event) => {
                  if (fromInteractiveChild(event.target, event.currentTarget)) return
                  onRowClick!(item)
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  if (fromInteractiveChild(event.target, event.currentTarget)) return
                  event.preventDefault()
                  onRowClick!(item)
                }}
                className={cn(
                  base,
                  'w-full cursor-pointer text-left hover:border-slate-200 active:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40'
                )}
              >
                {cardContent}
              </div>
            ) : (
              <div key={keyExtractor(item)} className={base}>
                {cardContent}
              </div>
            )
          })
        )}
      </div>
    </>
  )
}
