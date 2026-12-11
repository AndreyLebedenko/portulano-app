# Portulano

A local-first whiteboard for handwritten notes and diagrams, made for a tablet with a pen. Write on an open page, group ideas into blocks, zoom into them, and show your thinking to others one frame at a time.

**Try it:** https://andreylebedenko.github.io/portulano-site/

![A page in Portulano: a handwritten title, a text block, and a selected canvas block with its toolbar](docs/images/screenshot.png)

> **Early, limited release.** It works and is used for real notes, but there is no sync yet. [Back up what you care about](#your-data).

*A portulan is a hand-drawn sea chart: the coastline is filled in as it is discovered, the inland stays blank.*

## What you can do

- **Sketch on the page** with a quick pen, an eraser and a lasso. The page grows as you reach its edges.
- **Group ideas into canvas blocks** and zoom deep inside them.
- **Write text by hand.** Words you write in the input area flow into lines. You can edit them, split them, and mix them with typed words.
- **Rearrange freely:** move, resize, copy and paste blocks, strokes and words. Turn a loose sketch into a block with *Move to new canvas*.
- **Run a live show:** viewers open a link and receive exactly the frames you choose to send.
- **Work offline.** The app installs to the home screen and keeps everything on your device.

The interface is available in English and Russian.

## Install

Installing matters: a browser may delete the data of a site that is only opened in a tab.

| Device | How |
| --- | --- |
| iPad, iPhone (Safari) | **Share** → **Add to Home Screen** → **Add** |
| Android (Chrome) | **⋮** menu → **Install app** |

Requires a pen for writing (Apple Pencil or a stylus). The release is tested on iPad; Android is not tested yet. On a computer the mouse acts as the pen, which is handy for a quick look.

Updates download in the background and apply after you close the app and open it again.

## Basics

**The pen draws, fingers navigate.**

| Gesture | Result |
| --- | --- |
| Drag with one finger | Move around the page |
| Pinch with two fingers | Zoom |
| Tap a block with a finger | Select it. Tap empty space to return to your previous tool |
| Double-tap a block with a finger | Focus on the block |
| Pen | Does what the current tool says |

**Tools.** The bottom bar holds *Quick pen*, *Pen style*, *Eraser*, *Lasso*, *New canvas* and *New text block*. The column on the right holds *Menu*, *Select*, *Undo*, *Redo* and *Paste*. Move or resize a selected block with the pen.

**Focus.** Inside a canvas block you can zoom much further; the breadcrumbs at the top take you back through zoom levels. *Exit focus* returns to the page.

**Text blocks.** Write in the input area at the bottom; after a short pause the words move into the text. Tap with the pen to place the cursor or select a word. A dash under the baseline adds a space, or splits the selected word. *Keyboard* switches to typing.

**External keyboard.** Cmd/Ctrl with **C**, **X**, **V**, **D** (duplicate) and **A** (select all, with the lasso).

## Live show

A show lets viewers follow along without seeing your whole page, your toolbars or your false starts.

![What a viewer sees in the browser: the latest frame, a download button and the strip of earlier frames](docs/images/viewer.png)

1. **Menu** → **Show** → **Start show**. Send viewers the link or let them scan the QR code. They need no app and no account.
2. **Hold** the send button at the top left to send what is on screen. A short tap does nothing, on purpose: **a sent frame cannot be taken back.**
3. Tap the thumbnail for the link, the QR code and **End show**. Ending the show deletes all its frames from the server.

Starting a show requires the relay owner key. Watching does not. Without a key, **Share frame** still sends a picture of the screen through the system share sheet.

## Your data

- Notes stay **on your device**. There are no accounts and no analytics.
- The only content that leaves it is what you send yourself: show frames (stored on a Cloudflare relay until the show ends or expires), shared pictures and exported files.
- **Back up:** *Menu* → *Diagnostics* → **Export .wbpage**. **Import .wbpage** restores it and *replaces* the current page.
- **Removing the app from the home screen deletes its notes.** Export first.

The `.wbpage` file is an ordinary zip archive<!-- private:start --> with a documented format: [page](docs/wbpage-format.md), [strokes](docs/ink-format.md) (in Russian)<!-- private:end -->.

## Known limitations

- One page per device. No page list, sync, search, handwriting recognition, connectors between blocks, or PDF/image export of a whole page.
- Undo history is lost when the app restarts, including after switching the language.
- A frame that has not reached the relay is lost if you close the app.
- A very brief touch of your palm just before the pen lands may count as a tap and switch to *Select*.
- Narrow phone screens are not a target: some panels can overlap there.

## Feedback

Tell the person who gave you the link. Include what you did, what you expected, what happened, and the version line from *Menu* → *Diagnostics*.

<!-- private:start -->
## Development

TypeScript and Vite, one runtime dependency ([perfect-freehand](https://github.com/steveruizok/perfect-freehand)).

```sh
npm install
npm run dev     # dev server, reachable from the local network
npm test
npm run build
```

Running on a tablet, publishing, the relay and the code layout: [docs/development.md](docs/development.md). Design decisions: [technical specification](<.design/Whiteboard — техническая спецификация.md>) (in Russian).
<!-- private:end -->

## License

MIT. Source code: [github.com/AndreyLebedenko/portulano-app](https://github.com/AndreyLebedenko/portulano-app).
