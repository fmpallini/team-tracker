// Minimal ambient declarations for the Node surface the e2e specs use (they run in Node; the page code they drive does
// not). Same reasoning as test/node-globals.d.ts: no @types/node, so a Node-only API cannot slip into src/ and still
// typecheck. Only the members actually used are declared; add one here when a spec needs it.

declare module 'node:url' {
  export function pathToFileURL(path: string): URL
  export function fileURLToPath(url: string | URL): string
}

declare module 'node:path' {
  export function resolve(...paths: string[]): string
  export function join(...paths: string[]): string
  const path: { resolve: typeof resolve; join: typeof join }
  export default path
}

declare module 'node:crypto' {
  export function randomBytes(size: number): Uint8Array
  export function createHash(algorithm: 'sha256'): { update(data: Uint8Array | string): { digest(encoding: 'hex'): string } }
}

declare module 'node:fs' {
  export function mkdtempSync(prefix: string): string
  export function rmSync(path: string, options: { recursive?: boolean; force?: boolean; maxRetries?: number; retryDelay?: number }): void
  export function readFileSync(path: string | URL, encoding: 'utf8' | 'utf-8'): string
}

declare module 'node:os' {
  export function tmpdir(): string
}

declare const process: { env: Record<string, string | undefined> }

// Playwright's own typings name `Buffer` (setInputFiles' `buffer`), so this is the one they resolve to as well.
interface Buffer extends Uint8Array {
  toString(encoding?: 'base64' | 'utf8'): string
}
declare const Buffer: { from(data: ArrayLike<number> | ArrayBuffer | string, encoding?: 'base64' | 'utf8'): Buffer }
