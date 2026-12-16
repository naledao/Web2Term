const paths = {
  general: 'M4 7h3m4 0h9M4 17h9m4 0h3M9 5v4m6 6v4',
  archived: 'M4 7h16M5 7v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7M9 11h6M3 4h18v3H3Z',
  account: 'M15 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM5 20v-1.5a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4V20',
  devices: 'M6 4.5h12.5a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2ZM9 20h6m-3-3.5V20',
  proxy: 'M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 0 1 17 0ZM3.5 12h17M12 3.5c-4.5 4.6-4.5 12.4 0 17 4.5-4.6 4.5-12.4 0-17Z',
  loginImport: 'M13 4h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5M4 12h11m-4-4 4 4-4 4',
  mail: 'M5.5 5.5h13a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM4 7l8 6 8-6',
  updates: 'M20 9a8.5 8.5 0 1 0 .2 5M20 4v5h-5m-3-.5v4l2.4 1.4',
  search: 'M16 10.5a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0Zm-1 4.5 4.4 4.4',
  close: 'm6 6 12 12M18 6 6 18',
  light: 'M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4m0-12.8L17 7M7 17l-1.4 1.4',
  dark: 'M20.3 15.2A8.5 8.5 0 0 1 8.8 3.7a8.5 8.5 0 1 0 11.5 11.5Z',
  next: 'm10 6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  arrowDown: 'M12 4v15m-6-6 6 6 6-6',
  refresh: 'M20 4v5h-5M4 20v-5h5M5 9a7.5 7.5 0 0 1 12.9-3L20 9M4 15l2.1 3A7.5 7.5 0 0 0 19 15',
  more: 'M5 12h.01m7 0h.01m7 0h.01',
  edit: 'm4 16 12-12a2.8 2.8 0 0 1 4 4L8 20l-5 1 1-5ZM14 6l4 4',
  copy: 'M8 8V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-3M5 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Z',
  disconnect: 'M12 3.5v8M6.6 6.8a7.8 7.8 0 1 0 10.8 0',
  terminal: 'm5 6 6 6-6 6m8 0h6',
  download: 'M12 3v12m-4-4 4 4 4-4M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
  warning: 'M10.3 4.5a2 2 0 0 1 3.4 0l7 12A2 2 0 0 1 19 19.5H5a2 2 0 0 1-1.7-3l7-12ZM12 9v4m0 3h.01'
} as const

export default function SettingsIcon({ name }: { name: keyof typeof paths }) {
  return <svg className="preferences-icon" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
    <path d={paths[name]} />
  </svg>
}
