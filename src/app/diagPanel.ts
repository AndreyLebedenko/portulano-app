// The diagnostics panel ("Меню" → "Диагностика", closed by its own button): its text, refreshed while it is
// open, the "Проверить сохранение" check (К-4) and "Очистить данные".

import { checkRoundTrip } from '../ink/codec';
import type { Block, Page } from '../model/page';
import { LONG_FRAME_WINDOW, type Diagnostics } from './diagnostics';
import { PREVIEW_BUDGET_BYTES } from './previewPlan';
import type { PreviewStats } from './previews';
import type { PageSession } from './session';
import { snapshotLine, type LastSnapshot } from './snapshot';

export interface DiagState {
  diag: Diagnostics;
  /** Block in focus (or being left). */
  block: Block | null;
  page: Page | null;
  previews: PreviewStats;
  pageScale: number;
  innerScale: number;
  focusStrokes: number;
  annotationStrokes: number;
  session: PageSession | null;
  deviceId: string;
  /** Version, offline shell, storage (shell.ts). */
  extra?: readonly string[];
  errors: readonly string[];
  /** The last frame of "Показать" (step 9.1). */
  snapshot?: LastSnapshot | null;
  /** The push presentation: the state of the show, "key is set", the last answer of the relay (showControl.diagLines; never the key or the secret). */
  show?: readonly string[];
  /** The clipboard of the app and the last write to the system one (step 10.1). */
  clipboard?: string;
}

const f = (v: number | undefined, digits = 2) => (v === undefined || Number.isNaN(v) ? '—' : v.toFixed(digits));
const mb = (b: number) => (b / (1024 * 1024)).toFixed(1);
/** Strokes of a block (all words of a text block, in glyph coordinates). */
const strokesOf = (b: Block) => (b.kind === 'text' ? b.allStrokes() : b.strokes);

export function diagText(now: number, s: DiagState): string {
  const d = s.diag;
  const e2f = d.eventToFrameSummary();
  const ps = s.previews;
  const longest = d.longestFrame();
  const lines = [
    `Указатель: ${d.pointerType}`,
    `Давление: ${f(d.pressure, 3)}   Наклон X/Y: ${f(d.tiltX, 0)} / ${f(d.tiltY, 0)}`,
    `getCoalescedEvents: ${d.coalescedSupported ? 'есть' : 'нет'}   coalesced/событие: ${f(d.avgCoalesced(), 2)}`,
    `События пера: ${d.penRate(now)} /с`,
    `Событие → кадр: среднее ${f(e2f.mean, 1)} мс, p95 ${f(e2f.p95, 1)} мс (n=${e2f.n})`,
    `FPS: ${d.fps(now)}   Самый долгий кадр (из ${LONG_FRAME_WINDOW}): интервал ${f(longest.interval, 1)} мс, работа ${f(longest.work, 1)} мс`,
    `Превью: ${ps.count} в памяти, ${mb(ps.bytes)} МБ из ${mb(PREVIEW_BUDGET_BYTES)}; в очереди ${ps.queued}${ps.building ? ', строится' : ''}`,
    `Масштаб страницы: ×${f(s.pageScale, 3)}` + (s.block ? `   внутри блока: ×${f(s.innerScale, 2)}` : ''),
    snapshotLine(s.snapshot ?? null),
    ...(s.show ?? []),
    ...(s.clipboard ? [s.clipboard] : []),
  ];
  if (s.page) {
    const b = s.page.bounds;
    lines.push(
      `Страница: ${s.page.title}, блоков ${s.page.live.length}, границы ${b.w}×${b.h} (x ${b.x}, y ${b.y}), аннотаций ${s.page.annotations.strokes.length} (отрисовано ${s.annotationStrokes})`,
    );
  }
  lines.push(
    s.block
      ? `Штрихов в блоке: ${strokesOf(s.block).length}, отрисовано в кадре: ${s.focusStrokes}` +
          (s.block.kind === 'text' ? `, слов ${s.block.items.length}, строк ${s.block.layout.lines}` : '')
      : 'Не в фокусе',
    `Несохранённые изменения: ${s.session?.hasPending ? 'да' : 'нет'}${s.session && !s.session.persistent ? ' (страница не сохраняется)' : ''}`,
    `Устройство: ${s.deviceId}`,
    ...(s.extra ?? []),
    ...s.errors,
  );
  return lines.join('\n');
}

/** К-4: encode → decode the strokes of the block and report the max deviation in quantStep units. */
export function checkSaveText(b: Block | null): string {
  if (!b) return 'Сначала войдите в фокус блока и нарисуйте штрихи.';
  const strokes = strokesOf(b);
  if (strokes.length === 0) return `Блок ${b.id}: штрихов нет.`;
  try {
    const r = checkRoundTrip(strokes);
    const steps = strokes.map((s) => Math.log2(s.quantStep));
    const ok = r.maxDeviationSteps <= 0.5;
    return [
      `Блок ${b.id}: штрихов ${r.strokes}, точек ${r.points}, ${r.bytes} байт`,
      `quantStep: от 2^${Math.min(...steps)} до 2^${Math.max(...steps)}`,
      `Макс. отклонение: ${r.maxDeviationSteps.toFixed(4)} quantStep — ${ok ? 'OK (≤ 0.5)' : 'ПРЕВЫШЕНО (> 0.5)'}`,
    ].join('\n');
  } catch (e) {
    return `Ошибка: ${String(e)}`;
  }
}

/** What the panel needs from the app. */
export interface DiagHost {
  state(): DiagState;
  /** Block of "Проверить сохранение": the focused one or the last focused. */
  checkTarget(): Block | null;
  session(): PageSession | null;
  /** Before "Очистить данные": stop the pen, drop selections and the undo history. */
  beforeClear(): void;
}

const el = (id: string) => document.getElementById(id)!;
const REFRESH_MS = 200;

export class DiagPanel {
  private visible = false;
  private last = 0;

  constructor(private readonly host: DiagHost) {
    el('diag-close').addEventListener('click', () => this.setVisible(false));
    el('check-save').addEventListener('click', () => (el('check-result').textContent = checkSaveText(host.checkTarget())));
    el('clear-data').addEventListener('click', () => void this.clearData());
  }

  open(): void {
    this.setVisible(true);
  }

  private setVisible(v: boolean): void {
    this.visible = v;
    el('diag').classList.toggle('hidden', !v);
    if (v) this.render(performance.now());
  }

  /** Each frame: refreshes the text while the panel is open. */
  tick(now: number): void {
    if (this.visible && now - this.last > REFRESH_MS) this.render(now);
  }

  private render(now: number): void {
    this.last = now;
    el('diag-text').textContent = diagText(now, this.host.state());
  }

  /** Removes all strokes (blocks, words and annotations) of the current page; blocks stay. */
  private async clearData(): Promise<void> {
    const s = this.host.session();
    if (!s || !confirm(`Удалить все штрихи и аннотации на странице «${s.page.title}»? Блоки останутся. Отменить нельзя.`)) return;
    this.host.beforeClear();
    const ok = await s.clearStrokes();
    el('check-result').textContent = ok ? 'Данные очищены.' : 'Не удалось сохранить очистку (см. диагностику).';
  }
}
