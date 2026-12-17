import { memo, useMemo } from 'react'

import { cx } from './cx'

/** Deterministic mirrored 5×5 glyph derived from an address. */
function cellsFor(address: string): boolean[] {
  const hex = address.replace(/[^0-9a-f]/giu, '').slice(0, 15)
  const bits = Array.from({ length: 15 }, (_, index) => {
    const nibble = Number.parseInt(hex[index % hex.length] ?? '0', 16)
    return (nibble + index) % 2 === 0
  })
  const cells: boolean[] = []
  for (let row = 0; row < 5; row += 1) {
    for (let col = 0; col < 5; col += 1)
      cells.push(bits[row * 3 + Math.min(col, 4 - col)] ?? false)
  }
  return cells
}

export const AddressMark = memo(function AddressMark({
  address,
  size = 40,
  className,
  tone = 'accent',
}: {
  address: string
  size?: number
  className?: string
  tone?: 'accent' | 'ink'
}) {
  const { cells, rotation } = useMemo(() => {
    const seed = Number.parseInt(address.slice(0, 2), 16) || 0
    return { cells: cellsFor(address), rotation: (seed % 4) * 90 }
  }, [address])
  return (
    <span
      aria-hidden="true"
      className={cx(
        'identicon inline-grid shrink-0 place-items-center rounded-[9px] border border-line bg-surface-muted',
        tone === 'accent' ? 'text-accent' : 'text-ink',
        className,
      )}
      style={{ width: size, height: size }}
    >
      <svg
        width={Math.round(size * 0.82)}
        height={Math.round(size * 0.82)}
        viewBox="0 0 24 24"
        fill="none"
        shapeRendering="geometricPrecision"
      >
        <circle
          cx="12"
          cy="12"
          r="10.4"
          stroke="currentColor"
          strokeWidth="1"
          opacity="0.16"
        />
        <g transform={`rotate(${rotation} 12 12)`}>
          {cells.map((filled, index) =>
            filled ? (
              <rect
                key={index}
                x={5 + (index % 5) * 2.8}
                y={5 + Math.floor(index / 5) * 2.8}
                width="2.35"
                height="2.35"
                rx="0.35"
                fill="currentColor"
              />
            ) : null,
          )}
        </g>
        <path
          d="M12 1.6v2.2"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          opacity="0.7"
        />
      </svg>
    </span>
  )
})
