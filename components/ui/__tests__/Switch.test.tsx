// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import React from 'react'
import { Switch } from '../Switch'

afterEach(cleanup)

// The on/off control of the builder Settings tab: a real button with the
// switch role, named by a <label>, so Tab, Space and Enter work natively.
describe('Switch', () => {
  it('is a button with the switch role whose aria-checked follows checked', () => {
    const { rerender } = render(<Switch checked={false} onChange={() => {}} aria-label="Reminders" />)
    const sw = screen.getByRole('switch', { name: 'Reminders' })
    expect(sw.tagName).toBe('BUTTON')
    // type="button", so it never submits a surrounding form.
    expect(sw.getAttribute('type')).toBe('button')
    expect(sw.getAttribute('aria-checked')).toBe('false')

    rerender(<Switch checked onChange={() => {}} aria-label="Reminders" />)
    expect(sw.getAttribute('aria-checked')).toBe('true')
  })

  it('reports the opposite value on click and does not flip itself', () => {
    const onChange = vi.fn()
    render(<Switch checked={false} onChange={onChange} aria-label="Reminders" />)
    const sw = screen.getByRole('switch')
    fireEvent.click(sw)
    expect(onChange).toHaveBeenCalledWith(true)
    // Controlled: the parent decides the value.
    expect(sw.getAttribute('aria-checked')).toBe('false')
  })

  it('reports false when turned off', () => {
    const onChange = vi.fn()
    render(<Switch checked onChange={onChange} aria-label="Reminders" />)
    fireEvent.click(screen.getByRole('switch'))
    expect(onChange).toHaveBeenCalledWith(false)
  })

  it('takes its name from a <label htmlFor> and its description from aria-describedby', () => {
    render(
      <div>
        <label htmlFor="sw">Hide the title</label>
        <p id="sw-help">Anyone holding the link sees the card.</p>
        <Switch id="sw" checked={false} onChange={() => {}} aria-describedby="sw-help" />
      </div>
    )
    const sw = screen.getByRole('switch', { name: 'Hide the title' })
    expect(sw.getAttribute('aria-describedby')).toBe('sw-help')
    expect(screen.getByLabelText('Hide the title')).toBe(sw)
  })

  it('clicking the label flips it, like a checkbox label', () => {
    const onChange = vi.fn()
    render(
      <div>
        <label htmlFor="sw">Hide the title</label>
        <Switch id="sw" checked={false} onChange={onChange} />
      </div>
    )
    fireEvent.click(screen.getByText('Hide the title'))
    expect(onChange).toHaveBeenCalledWith(true)
  })

  it('does nothing when disabled', () => {
    const onChange = vi.fn()
    render(<Switch checked={false} onChange={onChange} disabled aria-label="Reminders" />)
    const sw = screen.getByRole('switch') as HTMLButtonElement
    expect(sw.disabled).toBe(true)
    fireEvent.click(sw)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('colours the track navy when on and the off token when off', () => {
    const { container, rerender } = render(
      <Switch checked onChange={() => {}} aria-label="Reminders" />
    )
    const track = container.querySelector('[data-switch-track]')!
    expect(track.className).toContain('bg-brand-navy')
    expect(track.className).not.toContain('bg-brand-toggle-off')
    rerender(<Switch checked={false} onChange={() => {}} aria-label="Reminders" />)
    expect(track.className).toContain('bg-brand-toggle-off')
    expect(track.className).not.toContain('bg-brand-navy')
  })
})
