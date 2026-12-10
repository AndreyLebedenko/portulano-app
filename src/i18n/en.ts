// The English words of the app (ru.ts has the keys). One term for one thing: canvas, text block, lasso, show,
// frame, viewer.

import { enCount } from './plural';
import type { AppStrings } from './ru';

const notInserted = (many: boolean) => (many ? 'Phrase not inserted' : 'Word not inserted');

export const en: AppStrings = {
  selfName: 'English',

  app: {
    loading: 'Loading…',
  },

  tools: {
    menu: 'Menu',
    select: 'Select',
    exitFocus: 'Exit focus',
    undo: 'Undo',
    redo: 'Redo',
    paste: 'Paste',
    penStyle: 'Pen style',
    selectAll: 'Select all',
    quickPen: 'Quick pen',
    pen: 'Pen',
    eraser: 'Eraser',
    lasso: 'Lasso',
    newCanvas: 'New canvas',
    newText: 'New text block',
    width: (w: number) => `Width ${w}`,
    colors: ['Black', 'Blue', 'Red', 'Green'],
    keyboard: 'Keyboard',
    copy: 'Copy',
    cut: 'Cut',
    duplicate: 'Duplicate',
    deleteWord: 'Delete word',
    show: 'Show',
    diagnostics: 'Diagnostics',
    focus: 'Focus',
    toCanvas: 'Move to new canvas',
    delete: 'Delete',
  },

  language: {
    loading: 'Still loading: switch the language in a moment',
    notSaved: 'Language not switched: changes are not saved on this device',
    showBusy: 'Language not switched: frames of the show are still being sent',
    showNotSaved: 'Language not switched: the show is not saved on this device',
    notStored: 'Language not switched: the choice cannot be saved on this device',
  },

  page: {
    userTitle: 'My page',
    testTitle: 'Test page K-5',
    ceiling: (side: number) => `${side.toLocaleString('en-US')} × ${side.toLocaleString('en-US')}`,
    migrated: 'Step 0 drawings were moved to the page',
    saveErrorPrefix: 'Save error',
    testBack: 'Back to my page',
    testOpen: 'Open the K-5 test page',
    testOpened: (title: string, canvases: number) => `${title}: ${enCount(canvases, 'canvas', 'canvases')}.`,
    noStorage: (e: string) => `IndexedDB is unavailable: ${e}. Changes are not saved.`,
    pageMissing: (id: string) => `page ${id} is not in the database`,
    openFailed: (e: string) => `Could not open the page: ${e}. Changes in this session are not saved.`,
    samePageId: 'the page in the file has the same pageId as the K-5 test page',
    testNoStorage: (e: string) => `IndexedDB is unavailable: ${e}`,
    testLoading: (done: number, total: number) => `Loading the test page: ${done} / ${total}`,
    testUnreadable: (e: string) => `Could not read the test page, creating it again: ${e}`,
    testGenerating: (i: number, total: number) => `Generating the test page: canvas ${i} / ${total}`,
    testSaving: 'Saving the test page…',
    testNotSaved: (e: string) => `The test page was not saved: ${e}`,
    blockInkBroken: (id: string, e: string) => `Block ${id}: could not read .ink (${e})`,
    textBroken: (id: string, e: string) => `Text block ${id}: could not read its content (${e})`,
    annotationsBroken: (e: string) => `Annotations: could not read .ink (${e})`,
  },

  refuse: {
    blockReadOnly: 'This block could not be read and is view-only',
    annotationsReadOnly: 'The annotations could not be read and are view-only',
    notHere: (ceiling: string) => `Not here: a page is at most ${ceiling}`,
    notSo: (ceiling: string) => `Not possible: a page is at most ${ceiling}`,
    taller: (ceiling: string) => `Not possible: the text would grow taller, and a page is at most ${ceiling}`,
    brokenEdges: 'This block could not be read: its left and top edges cannot be moved',
    strokeNotSaved: (ceiling: string) => `Stroke not saved: a page is at most ${ceiling}`,
    insertFailed: 'Could not paste',
    wordsNotInserted: (many: boolean, ceiling: string) => `${notInserted(many)}: a page is at most ${ceiling}`,
    typedNotInserted: (word: string, ceiling: string) => `Word “${word}” not inserted: a page is at most ${ceiling}`,
    dashNoSplit: 'The dash does not split the word: it needs ink on both sides',
    notSplit: (ceiling: string) => `Word not split: a page is at most ${ceiling}`,
  },

  // Drawn on one line each in the input zone: they have to fit a phone 390 px wide.
  zone: {
    split: 'A dash below the solid line splits the word there',
    replace: 'Write the word again to replace the selected one',
    write: 'Write here: after a pause, words go to the cursor',
    space: 'A dash below the line is a space; it inserts at once',
  },

  clipboard: {
    empty: 'Clipboard: empty',
    holds: (what: string) => `Clipboard: ${what}`,
    fromLastRun: (what: string) => `Clipboard: ${what}, from the last run`,
    nothing: 'empty',
    blocks: (n: number) => enCount(n, 'block'),
    canvasItems: (n: number) => enCount(n, 'canvas item'),
    words: (n: number) => enCount(n, 'word'),
    notStored: (e: string) => `Clipboard: not saved on the device (${e})`,
    written: (what: string, width: number, height: number, kb: string, withText: boolean) =>
      `Clipboard: ${what}; system clipboard: PNG ${width}×${height}, ${kb} KB${withText ? ' and text' : ''}`,
    notWritten: (what: string, reason: string) => `Clipboard: ${what}; not written to the system clipboard (${reason})`,
    noApi: 'this browser cannot write to the system clipboard',
    noBlockSurface: 'could not create a drawing surface for the block picture',
    noBlockPng: 'the browser could not encode the block as PNG',
    noBounds: 'nothing to draw: the selection has no bounds',
    noItemsSurface: 'could not create a drawing surface for the selection picture',
    noItemsPng: 'the browser could not encode the selection as PNG',
    noWords: 'nothing to draw: no words',
    noWordSurface: 'could not create a drawing surface for the word picture',
    noWordPng: 'the browser could not encode the word as PNG',
  },

  snapshot: {
    empty: 'nothing to show: the content area is empty',
    noSurface: 'could not create a drawing surface for the frame',
    noPng: 'the browser could not encode the frame as PNG',
    failed: (e: string) => `Could not take the frame: ${e}`,
    shareFailed: (reason: string) => `Share failed: ${reason}`,
    cancelled: 'Frame sharing cancelled',
    shared: 'Frame shared',
    downloaded: (name: string) => `Frame downloaded: ${name}`,
    lineNone: 'Last frame: none',
    line: (width: number, height: number, kb: string, drawMs: number, encodeMs: number, how: string, note: string) =>
      `Last frame: ${width}×${height} px, ${kb} KB, drawing ${drawMs} ms + PNG ${encodeMs} ms; ${how}${note ? ` (${note})` : ''}`,
    delivery: {
      shared: 'passed to Share',
      downloaded: 'downloaded',
      cancelled: 'cancelled',
      failed: 'failed',
      relay: 'for the relay (see the show line)',
    },
  },

  show: {
    start: 'Start show',
    shareFrame: 'Share frame',
    copyLink: 'Copy link',
    shareLink: 'Share link',
    qr: 'QR code',
    end: 'End show',
    running: (status: string) => `Show is live: ${status}`,
    offline: 'no connection',
    sent: (n: number) => `${n} sent`,
    queued: (n: number) => `${n} queued`,

    unknownError: 'unknown error',
    relayOffline: 'no connection to the relay',
    relayUnauthorized: 'the relay rejected the owner key',
    relayForbidden: 'the relay rejected the show secret',
    relayEnded: 'the show has already ended or expired',
    relayTooLarge: 'the frame is over the relay limit',
    relayTooMany: 'the show already has the maximum number of frames',
    relayNotConfigured: 'this build has no relay address',
    relayStatus: (status: number | undefined) => (status ? `the relay returned error ${status}` : 'the relay returned an error'),

    diagLive: (status: string, dropped: number) => `Show: live, ${status}${dropped ? `; not sent: ${dropped}` : ''}`,
    diagNone: 'Show: none',
    diagKey: (set: boolean) => `Relay owner key: ${set ? 'set' : 'not set'}`,
    diagLast: (n: number, ms: number, attempts: number) =>
      `Last frame on the relay: #${n}, ${ms} ms from the hold to the relay's answer${attempts > 1 ? ` (${enCount(attempts, 'attempt')})` : ''}`,

    notPersisted: 'The show is not saved on this device: it will be gone after the app restarts',
    unreadable: 'Could not read the saved show',
    expired: 'The previous show has expired',
    alreadyEnded: 'The previous show has already ended',
    endedWhileCapturing: 'The show ended while the frame was being taken: frame not sent',
    queueFull: (max: number) => `${enCount(max, 'frame')} already queued, this one was not taken: wait for a connection`,
    linkCopied: 'Link copied',
    copyFailed: 'Could not copy: the link is shown in the menu, select it',
    shareLinkFailed: 'Could not share: copy the link',
    started: 'Show started. The viewer link is in the show menu',
    notStarted: (why: string) => `Show not started: ${why}`,
    keyNotSaved: 'The key was not saved on this device: you will have to paste it again next time',
    keyRemoved: 'Owner key removed from this device',
    notEnded: (why: string) => `Show not ended: ${why}. It is still live, try again`,
    ended: 'Show ended, frames deleted for viewers',
    reset: (why: string, lost: number) =>
      `Frame not sent: ${why}. The show was reset${lost > 0 ? `, ${enCount(lost, 'more queued frame')} lost` : ''}. Start a new show`,
    frameDropped: (why: string, restGoOn: boolean) => `Frame not sent: ${why}.${restGoOn ? ' The other frames are being sent' : ''}`,

    confirmEnd: (queued: number) =>
      `End the show? The relay will delete all frames, and viewers will lose them. This cannot be undone.${
        queued > 0 ? ` ${enCount(queued, 'frame')} not sent yet will be lost.` : ''
      }`,
    keyTitle: 'Relay owner key',
    keyRetry: 'The relay rejected the key. Paste it again (it may have been changed).',
    keyAsk: 'Paste the key once: it is saved on this device and you will not be asked again.',
    cancel: 'Cancel',
    qrTooLong: 'The link is too long for a QR code: copy it',
    qrClose: 'Tap to close',
  },

  pult: {
    holdHint: 'Hold to send a frame',
    send: 'Send frame (hold)',
    offline: 'no connection',
    sent: (n: number) => `sent: ${n}`,
    queued: (n: number) => `queued: ${n}`,
    sending: 'sending…',
    window: (status: string) => `Show window: ${status}`,
  },

  diag: {
    close: 'Close diagnostics',
    checkSave: 'Check saving',
    clearData: 'Clear data',
    forgetKey: 'Forget relay key',
    forgetKeyTitle: 'The key will be asked again at “Start show”',
    exportPage: 'Export .wbpage',
    importPage: 'Import .wbpage',

    pointer: (type: string) => `Pointer: ${type}`,
    pressure: (p: string, tiltX: string, tiltY: string) => `Pressure: ${p}   Tilt X/Y: ${tiltX} / ${tiltY}`,
    coalesced: (supported: boolean, avg: string) => `getCoalescedEvents: ${supported ? 'yes' : 'no'}   coalesced/event: ${avg}`,
    penEvents: (rate: number) => `Pen events: ${rate} /s`,
    eventToFrame: (mean: string, p95: string, n: number) => `Event → frame: mean ${mean} ms, p95 ${p95} ms (n=${n})`,
    fps: (fps: number, window: number, interval: string, work: string) =>
      `FPS: ${fps}   Longest frame (of ${window}): interval ${interval} ms, work ${work} ms`,
    previews: (count: number, mb: string, budget: string, queued: number, building: boolean) =>
      `Previews: ${count} in memory, ${mb} MB of ${budget}; ${queued} queued${building ? ', building' : ''}`,
    pageScale: (s: string) => `Page zoom: ×${s}`,
    innerScale: (s: string) => `   inside the block: ×${s}`,
    page: (title: string, blocks: number, w: number, h: number, x: number, y: number, annotations: number, drawn: number) =>
      `Page: ${title}, ${enCount(blocks, 'block')}, bounds ${w}×${h} (x ${x}, y ${y}), ${enCount(annotations, 'annotation')} (${drawn} drawn)`,
    blockStrokes: (strokes: number, drawn: number) => `Strokes in the block: ${strokes}, drawn this frame: ${drawn}`,
    blockText: (words: number, lines: number) => `, ${enCount(words, 'word')}, ${enCount(lines, 'line')}`,
    notInFocus: 'Not in focus',
    unsaved: (pending: boolean, memoryOnly: boolean) => `Unsaved changes: ${pending ? 'yes' : 'no'}${memoryOnly ? ' (the page is not being saved)' : ''}`,
    device: (id: string) => `Device: ${id}`,

    checkFirst: 'Focus a block and draw some strokes first.',
    checkNone: (id: string) => `Block ${id}: no strokes.`,
    checkBlock: (id: string, strokes: number, points: number, bytes: number) =>
      `Block ${id}: ${enCount(strokes, 'stroke')}, ${enCount(points, 'point')}, ${enCount(bytes, 'byte')}`,
    checkQuant: (min: number, max: number) => `quantStep: from 2^${min} to 2^${max}`,
    checkDeviation: (steps: string, ok: boolean) => `Max deviation: ${steps} quantStep — ${ok ? 'OK (≤ 0.5)' : 'EXCEEDED (> 0.5)'}`,
    checkError: (e: string) => `Error: ${e}`,

    confirmClear: (title: string) => `Delete all strokes and annotations on the page “${title}”? Blocks stay. This cannot be undone.`,
    cleared: 'Data cleared.',
    clearFailed: 'Could not save the cleared page (see diagnostics).',
  },

  shell: {
    sw: {
      insecure: 'no — the page is not opened over HTTPS and will not start offline',
      unsupported: 'no — the browser has no Service Worker',
      dev: 'no — development mode (npm run dev)',
      registering: 'registering…',
      active: 'yes, the app is cached',
      error: 'error',
    },
    version: (v: string) => `Version: ${v}`,
    offline: (state: string, error: string | undefined) => `Offline (Service Worker): ${state}${error ? `: ${error}` : ''}`,
    updateWaiting: 'A new version is available — it applies after a restart',
    storage: (persisted: boolean | null) => `Persistent storage: ${persisted === null ? 'no API' : persisted ? 'yes' : 'no (the browser may delete data)'}`,
    launch: (standalone: boolean) => `Launched as: ${standalone ? 'installed app' : 'browser tab'}`,
  },

  install: {
    ios: 'iPad / iPhone, Safari: “Share” → “Add to Home Screen” → “Add”.',
    android: 'Android, Chrome: ⋮ menu → “Install app” (or “Add to Home screen”).',
    text: (how: string) => `Install the app to your home screen — the browser may delete data kept by a tab. ${how}`,
    close: 'Close',
  },

  transfer: {
    shareFile: 'Share file',
    notLoaded: 'The page is not loaded yet.',
    preparing: 'Preparing the file…',
    info: (name: string, kb: string, blocks: number) => `${name}: ${kb} KB, ${enCount(blocks, 'block')}`,
    exported: (info: string) => `Exported: ${info}`,
    exportCancelled: 'Export cancelled.',
    ready: (info: string) => `The file is ready (${info}). Tap the button with the Share icon (arrow up).`,
    downloaded: (info: string) => `Downloaded: ${info}`,
    exportFailed: (e: string) => `Export failed: ${e}`,
    shareFailed: (e: string, name: string) => `Sharing failed (${e}), the file was downloaded: ${name}`,
    replaceCurrent: (current: string, currentBlocks: number, title: string, blocks: number) =>
      `The current page “${current}” (${enCount(currentBlocks, 'block')}) will be replaced by the page “${title}” from the file (${enCount(blocks, 'block')}). This cannot be undone. Continue?`,
    replace: (title: string, blocks: number) => `The current page will be replaced by the page “${title}” from the file (${enCount(blocks, 'block')}). Continue?`,
    importCancelled: 'Import cancelled.',
    imported: (file: string, title: string, blocks: number, errors: boolean) =>
      `Imported from ${file}: “${title}”, ${enCount(blocks, 'block')}.${errors ? ' There are errors — see above.' : ''}`,
    importFailed: (e: string) => `File not imported: ${e}`,
  },

  wbpage: {
    unreadable: (e: string) => `could not read the archive: ${e}`,
    noManifest: (file: string) => `the archive has no ${file}`,
    notJson: (file: string, e: string) => `${file} is not JSON: ${e}`,
    newer: (version: number, supported: number) => `the file was written by a newer format version (schema ${version}), schema ${supported} is supported`,
    badSchema: (file: string, e: string) => `${file} does not match the schema: ${e}`,
    reservedId: (id: string) => `object id "${id}" is reserved`,
    flowId: (id: string) => `object id "${id}" is not allowed: the .flow ending is reserved`,
    noAnnotations: (file: string) => `the archive has no annotations file ${file}`,
    noFile: (file: string, id: string) => `the archive has no file ${file} of object ${id}`,
  },

  zip: {
    duplicate: (name: string) => `duplicate name in the archive: ${name}`,
    tooLarge: 'the archive is too large (zip64 is not supported)',
    notZip: 'the file is not a zip archive',
    multiDisk: 'multi-disk zip archives are not supported',
    zip64: 'zip64 is not supported',
    badDirectory: 'the zip directory is damaged',
    encrypted: (name: string) => `encrypted file in the archive: ${name}`,
    badHeader: (name: string) => `the header of file ${name} is damaged`,
    outOfBounds: (name: string) => `file ${name} runs past the end of the archive`,
    inflate: (name: string, e: string) => `could not unpack ${name}: ${e}`,
    method: (method: number, name: string) => `compression method ${method} is not supported (${name})`,
    size: (name: string, got: number, want: number) => `wrong size of file ${name}: ${got} instead of ${want}`,
    crc: (name: string) => `wrong checksum (CRC-32) of file ${name}`,
  },
};
