const pad2 = (n: number) => String(n).padStart(2, '0')

const SHANGHAI_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

function shanghaiParts(d: Date) {
  return Object.fromEntries(SHANGHAI_FMT.formatToParts(d).map((x) => [x.type, x.value]))
}

function formatUtcOffset(offsetMinutes: number): string {
  if (offsetMinutes === 0) return 'UTC'
  const sign = offsetMinutes > 0 ? '+' : '-'
  const abs = Math.abs(offsetMinutes)
  const h = Math.floor(abs / 60)
  const m = abs % 60
  return m === 0 ? `UTC${sign}${h}` : `UTC${sign}${h}:${pad2(m)}`
}

export function formatDateTimeTz(iso: string, local = false): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  if (local && typeof window !== 'undefined') {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())} ${formatUtcOffset(-d.getTimezoneOffset())}`
  }
  const p = shanghaiParts(d)
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} UTC+8`
}

export function formatDateGroupLabel(dateStr: string): string {
  const now = Date.now()
  const day = (ms: number) => {
    const p = shanghaiParts(new Date(ms))
    return `${p.year}-${p.month}-${p.day}`
  }
  if (dateStr === day(now)) return `${dateStr} · 今日`
  if (dateStr === day(now - 86400_000)) return `${dateStr} · 昨日`
  return dateStr
}

export function formatRelativeAge(iso: string): string {
  const ts = new Date(iso).getTime()
  if (Number.isNaN(ts)) return ''
  const m = Math.max(0, Math.floor((Date.now() - ts) / 60000))
  return m < 1 ? '<1m' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`
}
