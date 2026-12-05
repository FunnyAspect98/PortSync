export const iso = d => (d ? new Date(d).toISOString() : null)

/** HH:MM in the server's local timezone (set TZ to the port's timezone). */
export const clock = d => (d ? new Date(d).toTimeString().slice(0, 5) : null)

export function durationLabel(hours) {
  const minutes = Math.round(Number(hours) * 60)
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

/** Accepts an ISO date-time or "HH:MM" (today, server local time). Returns a Date or null. */
export function parseWhen(value, now = new Date()) {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value)
  if (match) {
    const date = new Date(now)
    date.setHours(Number(match[1]), Number(match[2]), 0, 0)
    return date
  }
  const date = new Date(value)
  return /^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(date.getTime()) ? date : null
}

export const addMinutes = (date, minutes) => new Date(new Date(date).getTime() + minutes * 60000)
export const code = (prefix, n, width = 2) => `${prefix}-${String(n).padStart(width, '0')}`
export const tempCode = () => `TMP-${Math.random().toString(36).slice(2, 12)}`
