import { useEffect, useId, useRef, type ReactNode } from 'react'
import type { Gender } from '../../core/types'
import { Icon, type IconName } from './Icon'

interface CheckboxProps {
  checked: boolean
  /** Shown as a dash: only some of the rows it stands for are ticked. */
  mixed?: boolean
  onChange(checked: boolean): void
  /** Required if there is no visible label. */
  label?: string
  disabled?: boolean
}

export function Checkbox({ checked, mixed = false, onChange, label, disabled }: CheckboxProps) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (input.current) input.current.indeterminate = mixed
  }, [mixed])
  return (
    <input
      ref={input}
      type="checkbox"
      className="checkbox"
      checked={checked}
      onChange={(event) => onChange(event.target.checked)}
      aria-label={label}
      title={label}
      disabled={disabled}
    />
  )
}

const GENDERS: readonly { value: Gender; label: string; short: string }[] = [
  { value: 'f', label: 'weiblich', short: 'w' },
  { value: 'm', label: 'männlich', short: 'm' },
  { value: 'u', label: 'unbekannt', short: '?' },
]

interface GenderControlProps {
  value: Gender
  onChange(gender: Gender): void
  label: string
}

/** In narrow tables style sheets show the short labels instead of the full ones. */
export function GenderControl({ value, onChange, label }: GenderControlProps) {
  const group = useId()
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {GENDERS.map((gender) => (
        <label key={gender.value} title={gender.label}>
          <input
            type="radio"
            name={group}
            checked={gender.value === value}
            onChange={() => onChange(gender.value)}
            aria-label={gender.label}
          />
          <span className="segment-full" aria-hidden="true">{gender.label}</span>
          <span className="segment-short" aria-hidden="true">{gender.short}</span>
        </label>
      ))}
    </div>
  )
}

interface SelectProps {
  value: string
  onChange(value: string): void
  label: string
  disabled?: boolean
  children: ReactNode
}

export function Select({ value, onChange, label, disabled, children }: SelectProps) {
  return (
    <span className="select">
      <select value={value} onChange={(event) => onChange(event.target.value)} aria-label={label} disabled={disabled}>
        {children}
      </select>
      <Icon name="chevronsUpDown" size={12} />
    </span>
  )
}

interface IconButtonProps {
  icon: IconName
  label: string
  onClick(): void
  disabled?: boolean
}

export function IconButton({ icon, label, onClick, disabled }: IconButtonProps) {
  return (
    <button type="button" className="icon-button" onClick={onClick} aria-label={label} title={label} disabled={disabled}>
      <Icon name={icon} />
    </button>
  )
}

interface NoticeProps {
  tone?: 'neutral' | 'error'
  icon?: IconName
  children: ReactNode
}

export function Notice({ tone = 'neutral', icon = 'info', children }: NoticeProps) {
  return (
    <div className="notice" data-tone={tone} role={tone === 'error' ? 'alert' : undefined}>
      <Icon name={tone === 'error' ? 'warning' : icon} />
      <div className="notice-text">{children}</div>
    </div>
  )
}
