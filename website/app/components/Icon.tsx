const icons = {
  play: <path fill="currentColor" stroke="none" d="M6 4a1 1 0 0 1 1.5-.86l13 8a1 1 0 0 1 0 1.72l-13 8A1 1 0 0 1 6 20Z" />,
  windows: <path fill="currentColor" stroke="none" d="M2 2h9.1v9.1H2zM12.9 2H22v9.1h-9.1zM2 12.9h9.1V22H2zM12.9 12.9H22V22h-9.1z" />,
  apple: <path fill="currentColor" stroke="none" d="M17.3 1c.1 1.3-.5 2.7-1.3 3.6-.9 1.1-2.2 1.8-3.5 1.7-.2-1.3.5-2.7 1.3-3.6.8-.9 2.3-1.7 3.5-1.7Zm3.3 7.4a5.1 5.1 0 0 0-2.5 4.4c0 2.9 2.2 4.2 3 4.5-.3.9-.7 1.8-1.3 2.7-1 1.4-2 3-3.6 3-1.5 0-1.9-.9-3.8-.9-1.8 0-2.4.9-3.8.9s-2.5-1.4-3.6-3C2.9 17 1.2 11.5 3.5 8.3a5.6 5.6 0 0 1 4.8-2.6c1.5 0 3 1 4 1 1 0 2.8-1.2 4.5-1a5.3 5.3 0 0 1 3.8 2.7Z" />,
  download: <path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5" />,
  archive: <path d="m12 2 9 5v10l-9 5-9-5V7l9-5ZM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5V13" />,
  external: <path d="M5 19 19 5M6 5h13v13" />,
  down: <path d="M12 3v17m-7-7 7 7 7-7" />,
  replay: <path d="M3 4v6h6M3.5 10a8.5 8.5 0 1 1 1.2 6" />,
  terminal: <path d="m4 5 7 7-7 7m9 0h7" />,
  folder: <path d="M2 7V5q0-1 1-1h6l2 3h10q1 0 1 1v10q0 2-2 2H4q-2 0-2-2Zm0 3h20" />,
  branch: <><path d="M6 8v8m2 1q10 0 10-9"/><circle cx="6" cy="5" r="2.5"/><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/></>,
  server: <path d="M3 4h18v6H3zm0 10h18v6H3zM7 7h1m-1 10h1" />,
  monitor: <path d="M2 4h20v13H2zm10 13v4m-4 0h8" />,
  check: <path d="m4 12 5 5L20 6" />,
  copy: <><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V4q0-1-1-1H5q-2 0-2 2v9q0 2 2 2" /></>,
  menu: <path d="M3 7h18M3 17h18" />,
  close: <path d="m5 5 14 14M19 5 5 19" />,
  plus: <path d="M4 12h16m-8-8v16" />,
}

export function Icon({ name, size = 18 }: { name: keyof typeof icons; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {icons[name]}
    </svg>
  )
}
