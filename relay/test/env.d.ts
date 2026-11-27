// Types of `exports` / `env` from "cloudflare:workers" inside tests: the Worker under test is src/index.ts.
declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import('../src/index');
  }
}
