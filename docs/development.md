# Development

## Commands

```sh
npm install
npm run dev                    # Vite with --host
npm test                       # Vitest
npm run typecheck              # tsc --noEmit
npm run build                  # type check and build into dist/
npm run preview                # serve dist/
npm run deploy -- --dry-run    # build the publish folder, push nothing
npm run deploy                 # publish to GitHub Pages
```

## Running on a tablet

Put the computer and the tablet on the same network, run `npm run dev` and open the `Network:` address on the tablet. On Windows, allow Node.js through the firewall for private networks if the page does not load.

Over plain HTTP no Service Worker is registered, so there is no offline start; to check offline behaviour locally use `npm run build`, `npm run preview` and `http://localhost:4173/`. Every address has its own IndexedDB: move notes between addresses, or between a browser tab and the installed app, with *Export .wbpage* and *Import .wbpage*.

## Publishing

`scripts/deploy.mjs` type-checks and builds into a temporary directory, clones the public site repository (`AndreyLebedenko/portulano-site`), replaces its files and pushes to `main`. Override the target with `DEPLOY_REPO` or `--repo=<url>`.

The site repository also gets a `README.md`: the project's one without everything between `<!-- private:start -->` and `<!-- private:end -->` (the parts for developers, whose links lead to files of this repository). The images it shows from `docs/images/` are copied to the same paths there. The deploy stops on a mark without its pair, on a missing image or a path that is not an image of `docs/images/`, or on a relative link to a file that is not published.

Before pushing, it checks that every file referenced by `index.html`, `view.html` and the Service Worker precache is present, and that the commit matches the build byte for byte. Any mismatch stops the push.

The version shown in *Diagnostics* is the short commit hash (with `+` for uncommitted changes) and the build time in UTC.

## Updates and offline

The precache list is generated at build time (`build/pwaBuild.mjs`, worker template `src/sw/sw.js`). A new version waits until the next launch. A version whose `index.html` refers to a file missing from its cache is not installed. `view.html` is always loaded from the network.

## Show relay

A Cloudflare Worker with a Durable Object lives in `relay/`, a separate package with its own tests and deployment: see [relay/README.md](../relay/README.md) (in Russian). The app takes the relay address from `VITE_RELAY_URL`: `.env.production` for production builds, `http://localhost:8787` (`wrangler dev`) in development.

## Code layout

| Path | Contents |
| --- | --- |
| `src/input/` | The only code that touches Pointer Events: palm rejection, taps, gestures, extrapolation |
| `src/ink/` | Stroke model, `.ink` codec, outlines, eraser and lasso geometry |
| `src/model/` | Page, blocks, text flow, edits, undo history, clipboard |
| `src/view/` | Cameras, layout, focus motion, selection and minimap geometry |
| `src/format/` | zip and `.wbpage` |
| `src/app/` | The application: wiring, rendering, tools, panels, storage, PWA, show |
| `src/viewer/` | The viewer page of a show (`view.html`) |
| `src/i18n/` | Interface text in English and Russian; a test fails on Russian text outside it |
| `test/` | Vitest tests |

## Storage

IndexedDB database `idealog`: page manifests (JSON), one `.ink` per canvas block and for page annotations, one `.flow` per text block, the device id, the clipboard, the show and the relay key. Edits are saved 0.8 s after the change and when the app is hidden.

## Device checks

Some things can only be verified on a real tablet.

- **Rendering load:** *Diagnostics* → **Open the K-5 test page** (30 blocks of 2000 strokes). Wait until no previews are queued, pan at several zoom levels; FPS should stay at 50 or more.
- **Saving:** *Diagnostics* → **Check saving** on a focused block; the maximum deviation must not exceed 0.5 quantStep.
- **Pen and gestures:** palm resting while writing, pinch and pan, finger taps, no iPadOS callouts or selection.
- **Show:** hold with a finger and with the pen, no accidental send from the thumb holding the tablet, delay until the frame reaches a viewer on another device, QR code from a phone camera, a show surviving an app restart.
