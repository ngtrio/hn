const SHANGHAI_TZ = 'Asia/Shanghai'

function toShanghaiDateParts(iso: string): { date: string; time: string } {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return { date: iso.slice(0, 10), time: '' }
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: SHANGHAI_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  const parts = Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]))
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  }
}

export function formatTimeHM(iso: string): string {
  return toShanghaiDateParts(iso).time
}

export function formatDateTime(iso: string): string {
  const { date, time } = toShanghaiDateParts(iso)
  return time ? `${date} ${time}` : date
}

export function formatDateGroupLabel(dateStr: string): string {
  const now = new Date()
  const today = toShanghaiDateParts(now.toISOString()).date
  const yesterday = toShanghaiDateParts(
    new Date(now.getTime() - 24 * 3600 * 1000).toISOString(),
  ).date
  if (dateStr === today) return `${dateStr} · 今日`
  if (dateStr === yesterday) return `${dateStr} · 昨日`
  return dateStr
}

export function formatRelativeAge(iso: string): string {
  const ts = new Date(iso).getTime()
  if (Number.isNaN(ts)) return ''
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000))
  if (diffMin < 1) return '刚刚'
  if (diffMin < 60) return `${diffMin}m`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h`
  return `${Math.floor(diffHr / 24)}d`
}
