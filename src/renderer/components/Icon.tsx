/** All icons share one 16 px grid and one stroke. */
const PATHS = {
  mask: 'M1.75 5.4c2.05-.95 4.3-.95 6.25 0 1.95-.95 4.2-.95 6.25 0 .3 3.5-.85 6.1-3.05 6.1C9.7 11.5 9 10.1 8 10.1s-1.7 1.4-3.2 1.4c-2.2 0-3.35-2.6-3.05-6.1ZM4.4 7.6h1.5M10.1 7.6h1.5',
  back: 'M5.25 3 2 6.25 5.25 9.5M2.25 6.25h7.5a3.5 3.5 0 0 1 0 7h-3',
  personCheck: 'M6.25 7.25a2.625 2.625 0 1 0 0-5.25 2.625 2.625 0 0 0 0 5.25ZM1.75 13.5c.2-2.5 1.9-4 4.5-4 .9 0 1.7.2 2.4.55M10 11.9l1.6 1.6 2.9-3.4',
  documents: 'M5.75 1.75h4l3 3v6a1.5 1.5 0 0 1-1.5 1.5h-5.5a1.5 1.5 0 0 1-1.5-1.5v-7.5a1.5 1.5 0 0 1 1.5-1.5ZM9.5 2v3h3M4.25 4.5a1.5 1.5 0 0 0-1.5 1.5v6.75a1.5 1.5 0 0 0 1.5 1.5h5.5',
  folder: 'M1.75 4.5A1.5 1.5 0 0 1 3.25 3h2.5l1.75 1.75h5.25a1.5 1.5 0 0 1 1.5 1.5v5.25a1.5 1.5 0 0 1-1.5 1.5h-9.5a1.5 1.5 0 0 1-1.5-1.5Z',
  settings: 'M2.25 5h6.5M12.25 5h1.5M2.25 11h1.5M7.25 11h6.5M10.5 6.75a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5ZM5.5 12.75a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5Z',
  search: 'M7 11.25a4.25 4.25 0 1 0 0-8.5 4.25 4.25 0 0 0 0 8.5ZM10.1 10.1l3.4 3.4',
  close: 'm4.5 4.5 7 7M11.5 4.5l-7 7',
  chevronRight: 'M6.25 4 10.25 8l-4 4',
  chevronLeft: 'M9.75 4 5.75 8l4 4',
  chevronsUpDown: 'M5.5 6.25 8 3.75l2.5 2.5M5.5 9.75 8 12.25l2.5-2.5',
  arrowRight: 'M2.75 8h10.5M9.75 4.5 13.25 8l-3.5 3.5',
  reload: 'M13.25 8a5.25 5.25 0 1 1-1.55-3.7L13.25 5.8M13.25 2.5v3.4H9.9',
  warning: 'M8 2.25 14.25 13H1.75L8 2.25ZM8 6.5v3M8 11.2v.05',
  info: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12ZM8 7.5v3.25M8 5.2v.05',
  check: 'm3.5 8.5 3 3 6-7',
} as const

export type IconName = keyof typeof PATHS

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={(1.5 * 16) / size}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  )
}
