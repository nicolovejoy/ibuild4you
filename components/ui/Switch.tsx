'use client'

// An on/off control: a real button with role="switch", so Tab reaches it and
// Space and Enter flip it with no key handler of our own. Controlled: it shows
// `checked` and reports the opposite value through onChange; the parent sets
// the new value.
//
// Name it with a <label htmlFor={id}> (clicking the label then flips it, as a
// checkbox label does), or with aria-labelledby / aria-label. Point
// aria-describedby at the help line under the label.
//
// Sizes follow the builder Settings tab mock: a 52x44 hit area, a 44x24 track
// right-aligned in it, a 20px knob. Navy when on, the warm grey token when off.
interface SwitchProps {
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
  id?: string
  'aria-describedby'?: string
  'aria-label'?: string
  'aria-labelledby'?: string
}

export function Switch({
  checked,
  onChange,
  disabled = false,
  id,
  'aria-describedby': describedBy,
  'aria-label': ariaLabel,
  'aria-labelledby': labelledBy,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-describedby={describedBy}
      aria-label={ariaLabel}
      aria-labelledby={labelledBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="group inline-flex h-11 w-[52px] shrink-0 items-center justify-end rounded-lg focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span
        data-switch-track
        aria-hidden
        className={`flex h-6 w-11 items-center rounded-full p-0.5 transition-colors motion-reduce:transition-none group-focus-visible:ring-2 group-focus-visible:ring-brand-navy group-focus-visible:ring-offset-2 ${
          checked ? 'bg-brand-navy' : 'bg-brand-toggle-off'
        }`}
      >
        <span
          className={`h-5 w-5 rounded-full bg-white shadow-sm transition-transform motion-reduce:transition-none ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </span>
    </button>
  )
}
