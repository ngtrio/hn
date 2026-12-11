const pad2 = (n: number) => String(n).padStart(2, '0')

const SHANGHAI_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

function shanghaiParts(d: Date) {
  return Object.fromEntries(SHANGHAI_FMT.formatToParts(d).map((x) => [x.type, x.value]))
}

export function formatRfc3339(iso: string, local = false): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  if (local && typeof window !== 'undefined') {
    const off = -d.getTimezoneOffset()
    const sign = off >= 0 ? '+' : '-'
    const abs = Math.abs(off)
    const tz = off === 0 ? 'Z' : `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}${tz}`
  }
  const p = shanghaiParts(d)
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}+08:00`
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
