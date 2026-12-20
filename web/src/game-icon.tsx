const paths = {
  stats: "M3 20h18M5 16v-5h3v5m3 0V4h3v12m3 0V8h3v8",
  battle:
    "M14.3 7.7 19 3l2-.3-.3 2.3-4.6 4.7M9.5 14.5 4 20m-1-1 2 2m-1-9 7 7M3 3l3 .5L17.5 15l-2.6 2.6L3.5 6 3 3ZM13 19l7-7m-3.5 4.5L21 21m-1.5.5 2-2",
  cards:
    "M5 16 2 5l8-2 1 3M8 19 6 7l9-1 1 3M10 9l11 2-2 11-11-2 2-11Zm4 4-2 2 1.5 2.5 2.3-1.9L14 13Z",
  replay: "M3.5 10a8.6 8.6 0 1 1 2.2 8M3 4.5V10h5.5M10 8.5l6 3.5-6 3.5Z",
  video: "M3 5h18v14H3ZM3 9h18M7 5v4m5-4v4m5-4v4m-7 3 4 2-4 2z",
  tools:
    "m4 20 8-8m-6 9-3-3m9.5-6.5C10 6 15.8 2 19 3l-4 4 2 2 4-4c1.1 4.2-3 8.6-8.5 6.5ZM4 4l3 1 3 4-1 1-4-3-1-3Zm10 11 5 6 2-2-6-5",
  settings:
    "M10 2h4l.7 2.6 2.5 1.5 2.6-.7 2 3.4-1.9 2v2.4l1.9 2-2 3.4-2.6-.7-2.5 1.5L14 22h-4l-.7-2.6-2.5-1.5-2.6.7-2-3.4 1.9-2v-2.4l-1.9-2 2-3.4 2.6.7 2.5-1.5L10 2ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Z",
  invite: "M3 5h18v14H3V5Zm0 1 9 7 9-7M3 18l6-6m12 6-6-6",
  arrow: "M2 12h19m-6-6 6 6-6 6",
};

export function GameIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
