const SHANGHAI_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function shanghaiParts(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return { date: iso.slice(0, 10), time: '' }
  const p = Object.fromEntries(SHANGHAI_FMT.formatToParts(d).map((x) => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` }
}

export const formatMonthDayTime = (iso: string) => {
  const { date, time } = shanghaiParts(iso)
  const md = date.length >= 10 ? date.slice(5) : date
  return time ? `${md} ${time}` : md
}
export const formatDateTime = (iso: string) => {
  const { date, time } = shanghaiParts(iso)
  return time ? `${date} ${time}` : date
}

export function formatDateGroupLabel(dateStr: string): string {
  const now = Date.now()
  if (dateStr === shanghaiParts(new Date(now).toISOString()).date) return `${dateStr} · 今日`
  if (dateStr === shanghaiParts(new Date(now - 86400_000).toISOString()).date) return `${dateStr} · 昨日`
  return dateStr
}

export function formatRelativeAge(iso: string): string {
  const ts = new Date(iso).getTime()
  if (Number.isNaN(ts)) return ''
  const m = Math.max(0, Math.floor((Date.now() - ts) / 60000))
  return m < 1 ? '刚刚' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`
}
