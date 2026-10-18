// Vite resolves `?no-inline` to the emitted file's URL (never a data: URI,
// which `<use href>` refuses). Declared here because this package doesn't
// depend on vite's client types; the apps that compile it do.
declare module '*.svg?no-inline' {
  const src: string;
  export default src;
}
