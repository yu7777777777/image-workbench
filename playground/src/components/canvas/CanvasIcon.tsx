const paths: Record<string, string | readonly string[]> = {
  image: 'M3 3h18v18H3z M3 16l5-5 5 5 3-3 5 5 M15 7h.01',
  text: 'M4 5h16 M12 5v15 M8 20h8',
  generate: 'M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z',
  select: 'M5 3l14 10-7 1-3 7z',
  hand: 'M8 12V6a2 2 0 0 1 4 0v5 M12 10V4a2 2 0 0 1 4 0v7 M16 9V6a2 2 0 0 1 4 0v9c0 4-3 7-7 7-3 0-5-2-7-5l-3-4a2 2 0 0 1 3-2l2 2',
  fit: 'M3 8V3h5 M16 3h5v5 M21 16v5h-5 M8 21H3v-5',
  undo: 'M8 4L3 9l5 5 M3 9h11a7 7 0 0 1 7 7v4',
  redo: 'M16 4l5 5-5 5 M21 9H10a7 7 0 0 0-7 7v4',
  library: 'M3 4h5v17H3z M11 4h4v17h-4z M18 4l3 16',
  download: 'M12 3v13 M6 10l6 6 6-6 M3 18v3h18v-3',
  close: 'M6 6l12 12 M18 6L6 18',
  play: 'M7 4l14 8-14 8z',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  link: 'M10 14l4-4 M8 16l-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0 M16 8l2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0',
  focus: 'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5 M4 4l5 5 M20 4l-5 5 M20 20l-5-5 M4 20l5-5',
  help: 'M9.5 9a2.5 2.5 0 1 1 4.7 1.2c-.7 1.1-2.2 1.4-2.2 3 M12 17h.01',
  compare: ['M12 3v18', 'M9 5H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h4', 'M15 5h4a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-4'],
  preview: ['M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z', 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z'],
  crop: ['M6 2v14a2 2 0 0 0 2 2h14', 'M18 22V8a2 2 0 0 0-2-2H2'],
  mask: ['M12 3a9 9 0 1 0 9 9', 'M12 3v18', 'M16.5 7.5L12 12'],
  brush: ['M18.37 2.63L14 7l-1.59-1.59a2 2 0 0 0-2.82 0L8 7l9 9 1.59-1.59a2 2 0 0 0 0-2.82L17 10l4.37-4.37a2.12 2.12 0 1 0-3-3z', 'M9 8c-2 3-4 3.5-7 4l8 10c2-1 6-5 6-7'],
  comment: 'M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z',
  trash: 'M3 6h18 M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2 M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6',
  sparkles: 'M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6z M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z',
  lock: ['M7 11V7a5 5 0 0 1 10 0v4', 'M5 11h14v10H5z'],
  plus: 'M12 5v14 M5 12h14',
  map: 'M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z M9 3v15 M15 6v15',
  refresh: ['M21 12a9 9 0 0 1-15.4 6.4L3 16', 'M3 12a9 9 0 0 1 15.4-6.4L21 8', 'M3 21v-5h5', 'M21 3v5h-5'],
  check: 'M5 12.5l4.5 4.5L19 7.5',
  align: 'M4 6h16 M4 12h10 M4 18h14',
}

export type CanvasIconName = keyof typeof paths

export function CanvasIcon({ name, size = 16 }: { name: CanvasIconName; size?: number }) {
  const entry = paths[name]
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {typeof entry === 'string' ? <path d={entry} /> : entry.map((d, index) => <path key={index} d={d} />)}
    </svg>
  )
}
