import { useSyncExternalStore, type CSSProperties } from 'react'
import { formatRelativeAge, formatRfc3339 } from '~/lib/time'

const subscribe = () => () => {}
const useIsClient = () => useSyncExternalStore(subscribe, () => true, () => false)

export function Time({
  iso,
  mode = 'relative',
  className,
  style,
}: {
  iso?: string | null
  mode?: 'relative' | 'rfc3339'
  className?: string
  style?: CSSProperties
}) {
  const isClient = useIsClient()
  if (!iso) return null
  const full = formatRfc3339(iso, isClient)
  const label = mode === 'rfc3339' ? full : formatRelativeAge(iso)
  if (!label) return null
  return (
    <time dateTime={iso} title={full} className={className} style={style} suppressHydrationWarning>
      {label}
    </time>
  )
}
