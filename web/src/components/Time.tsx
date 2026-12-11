import { useSyncExternalStore, type CSSProperties } from 'react'
import { formatDateTimeTz, formatRelativeAge } from '~/lib/time'

const subscribe = () => () => {}
const useIsClient = () => useSyncExternalStore(subscribe, () => true, () => false)

export function Time({
  iso,
  mode = 'relative',
  tipAlign = 'left',
  className,
  style,
}: {
  iso?: string | null
  mode?: 'relative' | 'full'
  tipAlign?: 'left' | 'right'
  className?: string
  style?: CSSProperties
}) {
  const isClient = useIsClient()
  if (!iso) return null
  const full = formatDateTimeTz(iso, isClient)
  const label = mode === 'full' ? full : formatRelativeAge(iso)
  if (!label) return null
  const tipClass = mode === 'relative' ? `time-tip ${tipAlign === 'right' ? 'tip-right' : ''}` : ''
  const cls = [tipClass, className].filter(Boolean).join(' ')
  return (
    <time
      dateTime={iso}
      data-tip={mode === 'relative' ? full : undefined}
      className={cls || undefined}
      style={style}
      suppressHydrationWarning
    >
      {label}
    </time>
  )
}
