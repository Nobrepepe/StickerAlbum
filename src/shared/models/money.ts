/**
 * Centralized money handling. All amounts are stored as integer minor
 * currency units (cents) and only formatted here.
 */

export function formatMoney(cents: number): string {
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  const whole = Math.floor(abs / 100)
  const minor = abs % 100
  // Brazilian thousands separator.
  const grouped = whole.toLocaleString('en-US').replaceAll(',', '.')
  return `${sign}R$ ${grouped},${String(minor).padStart(2, '0')}`
}
