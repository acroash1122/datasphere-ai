// Code-native icons keep the interface consistent without another dependency.
const paths = {
  database: 'M20 6c0 2.2-3.6 4-8 4S4 8.2 4 6s3.6-4 8-4 8 1.8 8 4Zm0 0v12c0 2.2-3.6 4-8 4s-8-1.8-8-4V6m0 6c0 2.2 3.6 4 8 4s8-1.8 8-4',
  chat: 'M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9H13a8.5 8.5 0 0 1 8 8v.5Z',
  bookmark: 'M6 3h12v18l-6-4-6 4V3Z',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  shield: 'M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Zm-4-10 3 3 5-6',
  menu: 'M4 6h16M4 12h16M4 18h16', close: 'm6 6 12 12M6 18 18 6',
  collapse: 'M9 3v18M3 3h18v18H3V3Zm14 6-3 3 3 3',
  expand: 'M9 3v18M3 3h18v18H3V3Zm11 6 3 3-3 3',
  logout: 'M9 21H4V3h5m5 4 5 5-5 5m-5-5h10', plus: 'M12 5v14M5 12h14',
  chevronDown: 'm6 9 6 6 6-6',
  sun: 'M12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4m0-12.8L17 7M7 17l-1.4 1.4M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  moon: 'M20.8 15.4A9 9 0 0 1 8.6 3.2 9 9 0 1 0 20.8 15.4Z',
  check: 'm5 12 4 4L19 6', warning: 'm12 3 10 18H2L12 3Zm0 6v4m0 4h.01',
  refresh: 'M20 7v5h-5M4 17v-5h5m-3-5a7 7 0 0 1 11-2l3 3M4 16l3 3a7 7 0 0 0 11-2',
  arrow: 'M5 12h14m-5-5 5 5-5 5', arrowLeft: 'M19 12H5m5-5-5 5 5 5',
  chart: 'M4 3v18h17M8 16v-5m5 5V7m5 9v-8', key: 'M15 7a4 4 0 1 1-6 3L2 17v5h5v-3h3l3-3m2-9h.01',
  eye: 'M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  sparkle: 'm12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z',
  clock: 'M12 8v5l3 2m6-3a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
};
export default function Icon({ name = 'database', size = 20, className = '', ...props }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    focusable="false" className={`shrink-0 ${className}`} {...props}><path d={paths[name] || paths.database} /></svg>;
}
