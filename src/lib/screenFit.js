// Picture fit: a kiosk panel can show the picture slightly too big, so its
// edges fall outside the visible glass (overscan). Each screen can pull its
// four edges in by a percentage of the screen (Screens → Settings).
//
// The whole picture is drawn at full size and then shrunk with a transform,
// so the kiosk app keeps its real 2160 × 2304 layout and taps still land right.

export const FIT_MAX = 10 // percent, per edge (same limit as the database)
export const FIT_EDGES = ['top', 'right', 'bottom', 'left']

const edge = v => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(Math.max(n, 0), FIT_MAX) : 0
}

/** Style for the player's stage. No margins (or bad data) = no change at all. */
export function fitStyle(fit) {
  const [top, right, bottom, left] = FIT_EDGES.map(k => edge(fit?.[k]))
  if (!top && !right && !bottom && !left) return {}
  const x = (100 - left - right) / 100
  const y = (100 - top - bottom) / 100
  return {
    transform: `translate(${left}%, ${top}%) scale(${x}, ${y})`,
    transformOrigin: '0 0',
  }
}
