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

export const LockIcon = () => <Svg size={16} round><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></Svg>
export const ArrowRightIcon = () => <Svg size={14} sw={1.8} round><path d="M5 12h14M13 6l6 6-6 6" /></Svg>
export const ArrowUpIcon = ({ size = 13 }: { size?: number }) => <Svg size={size} sw={2} round><path d="M12 19V5M5 12l7-7 7 7" /></Svg>
export const ArrowUpRightIcon = () => <Svg size={11} sw={2} round><path d="M7 17 17 7M8 7h9v9" /></Svg>
export const ExternalLinkIcon = () => <Svg size={13.5} round><path d="M15 3h6v6" /><path d="M10 14 21 3" /><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /></Svg>
export const CommentIcon = () => <Svg size={13.5} round><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" /></Svg>
export const BilingualIcon = () => <Svg size={14} sw={1.7} round><path d="m5 8 6 6" /><path d="m4 14 6-6 2-3" /><path d="M2 5h12" /><path d="M7 2h1" /><path d="m22 22-5-10-5 10" /><path d="M14 18h6" /></Svg>
export const ReadStateIcon = ({ read }: { read: boolean }) => (
  <Svg size={13.5} round>
    {read ? (
      <>
        <circle cx="12" cy="12" r="8.5" />
        <path d="m9 12 2 2 4-4" />
      </>
    ) : (
      <>
        <circle cx="12" cy="12" r="8.5" />
        <circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" />
      </>
    )}
  </Svg>
)
export const LinkIcon = () => <Svg size={13.5} round><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></Svg>
export const CheckIcon = () => <Svg size={13.5} sw={2.2} round><path d="M20 6 9 17l-5-5" /></Svg>
export const MoreIcon = () => <Svg size={14} sw={2}><circle cx="5" cy="12" r="1.3" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.3" fill="currentColor" stroke="none" /></Svg>
export const ChevronDownIcon = ({ open = false }: { open?: boolean }) => <Svg size={11} sw={2} round className={`chev ${open ? 'open' : ''}`}><path d="m6 9 6 6 6-6" /></Svg>
export const CloseIcon = () => <Svg size={10} sw={2.2}><path d="M18 6 6 18M6 6l12 12" /></Svg>
export const SunIcon = () => <Svg><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" /></Svg>
export const MoonIcon = () => <Svg size={13.5} round><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" /></Svg>
export const DensityRichIcon = () => <Svg><path d="M4 6h16M4 10h11M4 16h16M4 20h11" /></Svg>
export const DensityCompactIcon = () => <Svg><path d="M4 6h16M4 12h16M4 18h16" /></Svg>
export const RssIcon = () => <Svg size={13} sw={1.8} round><path d="M4 11a9 9 0 0 1 9 9M4 4a16 16 0 0 1 16 16" /><circle cx="5" cy="19" r="1.2" fill="currentColor" stroke="none" /></Svg>
