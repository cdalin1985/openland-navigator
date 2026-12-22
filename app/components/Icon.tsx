const paths = {
  find: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
  saved: "M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1Z",
  sale: "M5 2h9l5 5v15H5ZM14 2v6h5M9 12h6m-6 4h6",
  layers: "M2 7 12 2l10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5",
  tools: "M21 4l-4 4-2-2 4-4a6 6 0 0 0-8 7L2.7 17.3a2.8 2.8 0 0 0 4 4L15 13a6 6 0 0 0 6-9Z",
  plus: "M5 12h14M12 5v14", minus: "M5 12h14", close: "M5 5l14 14M19 5 5 19",
  scan: "M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 1 1 17 0ZM12 1v5m0 12v5M1 12h5m12 0h5",
  locate: "M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM12 1v3m0 16v3M1 12h3m16 0h3M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
  pin: "M4 10a8 8 0 1 1 16 0c0 3-3 6-8 12C7 16 4 13 4 10ZM14.5 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z",
  pick: "M3 20 14 8l2 2L5 22ZM6 3c8-2 16 5 15 13C16 8 10 4 6 3Z",
  recent: "M3 11a9 9 0 1 1 2 7M2 5l1 6 5-2M12 7v5l3 2",
  next: "m9 5 7 7-7 7", back: "m15 5-7 7 7 7", check: "m4 12 5 5L20 6",
  download: "M12 2v13M6 9l6 6 6-6M3 16v5h18v-5",
  bell: "M6 9a6 6 0 1 1 12 0c0 6 3 8 3 8H3s3-2 3-8ZM10 21a2 2 0 0 0 4 0",
  copy: "M8 8h12v13H8ZM4 16H3V3h12v1", box: "M3 3h18v18H3ZM8 3v4m4-4v2m4-2v4M3 8h4m-4 4h2m-2 4h4",
};

export function Icon({ name, size = 22 }: { name: keyof typeof paths; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>;
}

export function Wordmark() {
  return <div className="wordmark">
    <svg aria-hidden="true" viewBox="0 0 64 32" fill="none" stroke="currentColor" strokeWidth="2.8"><path d="M1 29 14 14l7 7L38 3l9 12 4-4 11 17H22"/></svg>
    <span><b>OpenLand</b> Navigator</span>
  </div>;
}
