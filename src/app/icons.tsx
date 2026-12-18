import type { ReactNode, SVGProps } from 'react'

import { cx } from './cx'

export type IconName =
  | 'activity'
  | 'alert'
  | 'arrow-down-left'
  | 'arrow-up-right'
  | 'camera'
  | 'check'
  | 'chevron-down'
  | 'chevron-right'
  | 'clock'
  | 'copy'
  | 'download'
  | 'eye'
  | 'eye-off'
  | 'home'
  | 'info'
  | 'key'
  | 'layers'
  | 'link-off'
  | 'lock'
  | 'monitor'
  | 'moon'
  | 'node'
  | 'pencil'
  | 'plus'
  | 'qr'
  | 'refresh'
  | 'send'
  | 'settings'
  | 'shield'
  | 'sun'
  | 'trash'
  | 'wallet'
  | 'x'

const PATHS: Record<IconName, ReactNode> = {
  activity: <path d="M2.5 12h3.2l1.7-5 2.7 10 2.1-7 1.5 2h4.8" />,
  alert: (
    <>
      <path d="M12 4.2 21 20H3L12 4.2Z" />
      <path d="M12 9.5v4.2" />
      <path d="M12 17.1h.01" />
    </>
  ),
  'arrow-down-left': (
    <>
      <path d="M17 7 7 17" />
      <path d="M16 17H7V8" />
    </>
  ),
  'arrow-up-right': (
    <>
      <path d="M7 17 17 7" />
      <path d="M8 7h9v9" />
    </>
  ),
  camera: (
    <>
      <path d="M4 8.5h3l1.3-2h7.4l1.3 2h3v10H4v-10Z" />
      <circle cx="12" cy="13" r="3.2" />
    </>
  ),
  check: <path d="m4.5 12.5 4.5 4.5 10-10.5" />,
  'chevron-down': <path d="m5 9 7 7 7-7" />,
  'chevron-right': <path d="m9 5 7 7-7 7" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 1.8" />
    </>
  ),
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
      <path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" />
    </>
  ),
  download: (
    <>
      <path d="M12 3.5v11" />
      <path d="m7.5 10.5 4.5 4.5 4.5-4.5" />
      <path d="M4.5 17.5v1a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-1" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6 6.2 12 6.2 21.5 12 21.5 12 18 17.8 12 17.8 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="2.6" />
    </>
  ),
  'eye-off': (
    <>
      <path d="M4 4.5 20 20.5" />
      <path d="M9.6 6.7A10.7 10.7 0 0 1 12 6.2c6 0 9.5 5.8 9.5 5.8a17 17 0 0 1-3 3.5" />
      <path d="M6.3 8.4A17.6 17.6 0 0 0 2.5 12s3.5 5.8 9.5 5.8a10 10 0 0 0 4-.8" />
      <path d="M10.2 10.3a2.6 2.6 0 0 0 3.6 3.6" />
    </>
  ),
  home: (
    <>
      <path d="m3.5 10.5 8.5-7 8.5 7" />
      <path d="M5.5 9.5v9a1.5 1.5 0 0 0 1.5 1.5h10a1.5 1.5 0 0 0 1.5-1.5v-9" />
      <path d="M9.5 20v-5.5h5V20" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5" />
      <path d="M12 7.8h.01" />
    </>
  ),
  key: (
    <>
      <circle cx="8.5" cy="15.5" r="3.5" />
      <path d="m11.2 12.8 7.3-7.3" />
      <path d="m15.8 8.2 2 2" />
      <path d="m17.8 6.2 2 2" />
    </>
  ),
  layers: (
    <>
      <path d="m12 3.5 8.5 4.5-8.5 4.5L3.5 8 12 3.5Z" />
      <path d="m4.5 12 7.5 4 7.5-4" />
      <path d="m4.5 16 7.5 4 7.5-4" />
    </>
  ),
  'link-off': (
    <>
      <path d="M9 17H7A5 5 0 0 1 7 7h2" />
      <path d="M15 7h2a5 5 0 0 1 4 8" />
      <path d="m2 2 20 20" />
    </>
  ),
  lock: (
    <>
      <rect x="4.5" y="10" width="15" height="10" rx="2" />
      <path d="M8 10V7.5a4 4 0 0 1 8 0V10" />
      <path d="M12 14v2.5" />
    </>
  ),
  monitor: (
    <>
      <rect x="3.5" y="4.5" width="17" height="12" rx="2" />
      <path d="M9 20h6" />
      <path d="M12 16.5V20" />
    </>
  ),
  moon: <path d="M20 14.2A8.3 8.3 0 0 1 9.8 4a8.5 8.5 0 1 0 10.2 10.2Z" />,
  node: (
    <>
      <rect x="3.5" y="4" width="17" height="6.5" rx="1.6" />
      <rect x="3.5" y="13.5" width="17" height="6.5" rx="1.6" />
      <path d="M7 7.25h.01M7 16.75h.01" />
      <path d="M11 7.25h6M11 16.75h6" />
    </>
  ),
  pencil: (
    <>
      <path d="M4 20h4l10-10a2.8 2.8 0 0 0-4-4L4 16v4Z" />
      <path d="m13.5 6.5 4 4" />
    </>
  ),
  plus: (
    <>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </>
  ),
  qr: (
    <>
      <rect x="4" y="4" width="6" height="6" rx="1" />
      <rect x="14" y="4" width="6" height="6" rx="1" />
      <rect x="4" y="14" width="6" height="6" rx="1" />
      <path d="M14 14h2v2h-2zM18 14h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2z" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 11a8 8 0 0 0-13.6-4.6L4 8.8" />
      <path d="M4 4.5v4.3h4.3" />
      <path d="M4 13a8 8 0 0 0 13.6 4.6L20 15.2" />
      <path d="M20 19.5v-4.3h-4.3" />
    </>
  ),
  send: (
    <>
      <path d="M20.5 3.5 3.8 10.2l6.6 2.4 2.4 6.6 7.7-15.7Z" />
      <path d="m10.4 12.6 5.4-5.4" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h10" />
      <path d="M18 7h2" />
      <path d="M4 17h3" />
      <path d="M11 17h9" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3.2 19 6v5.4c0 4.4-2.9 7.6-7 9.4-4.1-1.8-7-5-7-9.4V6l7-2.8Z" />
      <path d="m9 11.8 2.2 2.2 4-4.2" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 7h15" />
      <path d="M9 7V5.5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5.5V7" />
      <path d="M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12" />
      <path d="M10 11v5M14 11v5" />
    </>
  ),
  wallet: (
    <>
      <path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H18a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7.5Z" />
      <path d="M4 8h14" />
      <path d="M16 12h4v4h-4a2 2 0 0 1 0-4Z" />
    </>
  ),
  x: (
    <>
      <path d="m6 6 12 12" />
      <path d="m18 6-12 12" />
    </>
  ),
}

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName
  size?: number
}

export function Icon({ name, size = 20, className, ...props }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-icon={name}
      className={cx('shrink-0', className)}
      {...props}
    >
      {PATHS[name]}
    </svg>
  )
}

const MASTER_MARK = {
  box: 124,
  scale: 1.15,
  ring: 25,
  stroke: 6,
  spoke: 44,
  knob: 47,
  knobRadius: 6.5,
  hub: 9,
}
const CUT_MARK = {
  box: 112,
  scale: 1,
  ring: 27,
  stroke: 10,
  spoke: 44,
  knob: 47,
  knobRadius: 8.5,
  hub: 13,
}
const CUT_MARK_MAX_SIZE = 32
const MARK_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315]

/**
 * The Helm Wallet mark: an eight-spoke ship's wheel. At 32px and below it uses
 * a heavier cut so strokes do not collapse. Geometry mirrors public/logo.svg
 * and public/favicon.svg.
 */
export function HelmMark({
  size = 20,
  className,
  ...props
}: Omit<SVGProps<SVGSVGElement>, 'name'> & { size?: number }) {
  const mark = size <= CUT_MARK_MAX_SIZE ? CUT_MARK : MASTER_MARK
  const centre = mark.box / 2
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={size}
      height={size}
      viewBox={`0 0 ${mark.box} ${mark.box}`}
      fill="none"
      className={cx('shrink-0', className)}
      {...props}
    >
      <g
        transform={`translate(${centre} ${centre}) scale(${mark.scale})`}
        fill="currentColor"
        stroke="currentColor"
      >
        <circle r={mark.ring} fill="none" strokeWidth={mark.stroke} />
        <g strokeWidth={mark.stroke} strokeLinecap="round">
          {MARK_ANGLES.map((angle) => (
            <g key={angle} transform={`rotate(${angle})`}>
              <line y2={-mark.spoke} />
              <circle cy={-mark.knob} r={mark.knobRadius} stroke="none" />
            </g>
          ))}
        </g>
        <circle r={mark.hub} stroke="none" />
      </g>
    </svg>
  )
}
