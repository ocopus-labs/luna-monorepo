// The few Node APIs `hub-runtime.test.ts` and `pricing-parity.test.ts` use (the package compiles with
// `types: []` so src stays free of Node and DOM types; Vitest runs on Node).
declare module 'node:fs' {
  export function existsSync(path: string): boolean;
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function writeFileSync(path: string, data: string): void;
}
declare module 'node:path' {
  export function dirname(path: string): string;
  export function resolve(...paths: string[]): string;
}
declare module 'node:url' {
  export function fileURLToPath(url: string): string;
  export function pathToFileURL(path: string): { href: string };
}
declare module 'node:vm' {
  const vm: {
    createContext(sandbox: object): object;
    runInContext(code: string, context: object): unknown;
    runInNewContext(code: string, context?: object): unknown;
  };
  export default vm;
}
declare const process: { env: Record<string, string | undefined> };
interface ImportMeta {
  readonly url: string;
}
