/**
 * F7: the prompt card itself. Presentational only.
 */
import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { SilentRecordingPrompt } from '@/components/consultation/SilentRecordingPrompt'

const noop = () => undefined

describe('SilentRecordingPrompt', () => {
  it('renders nothing when there is no countdown', () => {
    const { container } = render(
      <SilentRecordingPrompt secondsLeft={null} onKeep={noop} onEnd={noop} />
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('asks the question in the words the spec gives, with a live countdown', () => {
    render(<SilentRecordingPrompt secondsLeft={20} onKeep={noop} onEnd={noop} />)
    const card = screen.getByTestId('silent-recording-prompt')
    expect(card).toHaveAttribute('role', 'alertdialog')
    expect(card).toHaveTextContent(
      /doesn't seem like you're saying anything\. Do you want to end the recording\?/i
    )
    const count = screen.getByText('20s')
    expect(count).toHaveAttribute('aria-live', 'polite')
    expect(count.className).toContain('tabular-nums')
  })

  it('focuses Keep recording so it can be answered from the keyboard', () => {
    render(<SilentRecordingPrompt secondsLeft={20} onKeep={noop} onEnd={noop} />)
    expect(screen.getByRole('button', { name: /keep recording/i })).toHaveFocus()
  })

  it('offers both answers, each firing once', async () => {
    const user = userEvent.setup()
    const onKeep = vi.fn()
    const onEnd = vi.fn()
    const { rerender } = render(
      <SilentRecordingPrompt secondsLeft={12} onKeep={onKeep} onEnd={onEnd} />
    )
    await user.click(screen.getByRole('button', { name: /keep recording/i }))
    expect(onKeep).toHaveBeenCalledTimes(1)
    expect(onEnd).not.toHaveBeenCalled()

    rerender(<SilentRecordingPrompt secondsLeft={12} onKeep={onKeep} onEnd={onEnd} />)
    await user.click(screen.getByRole('button', { name: /end recording now/i }))
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(onKeep).toHaveBeenCalledTimes(1)
  })

  it('keeps focus on the button as the countdown ticks', () => {
    const { rerender } = render(
      <SilentRecordingPrompt secondsLeft={20} onKeep={noop} onEnd={noop} />
    )
    const keep = screen.getByRole('button', { name: /keep recording/i })
    expect(keep).toHaveFocus()

    // A countdown that remounted, or that stole focus every second, would make
    // the card unanswerable by keyboard.
    for (const n of [19, 18, 1]) {
      rerender(<SilentRecordingPrompt secondsLeft={n} onKeep={noop} onEnd={noop} />)
      expect(screen.getByText(`${n}s`)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /keep recording/i })).toBe(keep)
      expect(keep).toHaveFocus()
    }
  })
})
