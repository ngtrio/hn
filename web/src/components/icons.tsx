import type { ReactNode } from 'react'

const Svg = ({
  size = 14, sw = 1.75, round = false, className, children,
}: {
  size?: number; sw?: number; round?: boolean; className?: string; children: ReactNode
}) => (
  <svg
    className={className}
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={sw}
    strokeLinecap="round"
    strokeLinejoin={round ? 'round' : undefined}
  >
    {children}
  </svg>
)

export const ArrowUpRightIcon = () => <Svg size={11} sw={2} round><path d="M7 17 17 7M8 7h9v9" /></Svg>
export const ChevronDownIcon = ({ open = false }: { open?: boolean }) => <Svg size={11} sw={2} round className={`chev ${open ? 'open' : ''}`}><path d="m6 9 6 6 6-6" /></Svg>
export const CloseIcon = () => <Svg size={10} sw={2.2}><path d="M18 6 6 18M6 6l12 12" /></Svg>
export const SunIcon = () => <Svg><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" /></Svg>
export const MoonIcon = () => <Svg size={13.5} round><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" /></Svg>
export const DensityRichIcon = () => <Svg><path d="M4 6h16M4 10h11M4 16h16M4 20h11" /></Svg>
export const DensityCompactIcon = () => <Svg><path d="M4 6h16M4 12h16M4 18h16" /></Svg>
export const RssIcon = () => <Svg size={13} sw={1.8} round><path d="M4 11a9 9 0 0 1 9 9M4 4a16 16 0 0 1 16 16" /><circle cx="5" cy="19" r="1.2" fill="currentColor" stroke="none" /></Svg>
