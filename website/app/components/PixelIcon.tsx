// Hand-drawn on a 24 × 24 pixel grid to match the landscape artwork.
const pixels = {
  chat: (
    <>
      <path fill="#bf813b" d="M9 10h13v9h-2v3h-2v-2h-2v-1H9z" />
      <path fill="#ffbf51" d="M2 3h16v2h2v9h-2v2h-8v2H8v2H6v-4H2v-2H0V5h2z" />
      <path fill="#ffe6aa" d="M2 3h16v2H2zM0 5h2v7H0z" />
      <path fill="#29212c" d="M5 9h2v2H5zm4 0h2v2H9zm4 0h2v2h-2z" />
    </>
  ),
  server: (
    <>
      <path fill="#936b4a" d="M2 5h20v6H2zm0 9h20v6H2z" />
      <path fill="#ffc256" d="M2 3h20v6H2zm0 9h20v6H2z" />
      <path fill="#ffe6aa" d="M2 3h20v1H2zm0 9h20v1H2z" />
      <path fill="#392523" d="M4 5h3v2H4zm8 0h1v2h-1zm3 0h1v2h-1zm3 0h1v2h-1zM4 14h3v2H4zm8 0h1v2h-1zm3 0h1v2h-1zm3 0h1v2h-1z" />
    </>
  ),
  clock: (
    <>
      <path fill="#d38839" d="M7 4h10v2h3v3h2v8h-2v3h-3v2H7v-2H4v-3H2V9h2V6h3z" />
      <path fill="#ffcc67" d="M8 2h8v2h3v3h2v8h-2v3h-3v2H8v-2H5v-3H3V7h2V4h3z" />
      <path fill="#30252a" d="M9 5h6v2h2v2h1v5h-2v2h-2v1H9v-2H7v-2H6V8h2V7h1z" />
      <path fill="#ffe6aa" d="M11 7h2v4h3v2h-5z" />
    </>
  ),
  desktop: (
    <>
      <path fill="#d38839" d="M2 5h19v13h-9v2h3v2H5v-2h4v-2H2z" />
      <path fill="#ffcc67" d="M1 3h20v13H1z" />
      <path fill="#30252a" d="M3 5h16v9H3z" />
      <path fill="#ffe6aa" d="M12 9h2v2h2v2h2v2h2v2h2v1h-4v2h2v2h-3v-2h-2v-2h-1v2h-2z" />
    </>
  ),
}

export default function PixelIcon({ name }: { name: keyof typeof pixels }) {
  return <svg aria-hidden="true" width="48" height="48" viewBox="0 0 24 24" shapeRendering="crispEdges">{pixels[name]}</svg>
}
