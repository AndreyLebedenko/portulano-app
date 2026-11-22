// Text of the diagnostics panel and of the "Проверить сохранение" check (К-4).

import { checkRoundTrip } from '../ink/codec';
import type { CanvasObject } from '../model/canvasObject';
import type { Page } from '../model/page';
import { LONG_FRAME_WINDOW, type Diagnostics } from './diagnostics';
import { PREVIEW_BUDGET_BYTES } from './previewPlan';
import type { PreviewStats } from './previews';
import type { PageSession } from './session';

export interface DiagState {
  diag: Diagnostics;
  /** Block in focus (or being left). */
  block: CanvasObject | null;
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
}

const f = (v: number | undefined, digits = 2) => (v === undefined || Number.isNaN(v) ? '—' : v.toFixed(digits));
const mb = (b: number) => (b / (1024 * 1024)).toFixed(1);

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
  ];
  if (s.page) {
    const b = s.page.bounds;
    lines.push(
      `Страница: ${s.page.title}, блоков ${s.page.live.length}, границы ${b.w}×${b.h} (x ${b.x}, y ${b.y}), аннотаций ${s.page.annotations.strokes.length} (отрисовано ${s.annotationStrokes})`,
    );
  }
  lines.push(
    s.block ? `Штрихов в блоке: ${s.block.strokes.length}, отрисовано в кадре: ${s.focusStrokes}` : 'Не в фокусе',
    `Несохранённые изменения: ${s.session?.hasPending ? 'да' : 'нет'}${s.session && !s.session.persistent ? ' (страница не сохраняется)' : ''}`,
    `Устройство: ${s.deviceId}`,
    ...(s.extra ?? []),
    ...s.errors,
  );
  return lines.join('\n');
}

/** К-4: encode → decode the strokes of the block and report the max deviation in quantStep units. */
export function checkSaveText(b: CanvasObject | null): string {
  if (!b) return 'Сначала войдите в фокус блока и нарисуйте штрихи.';
  if (b.strokes.length === 0) return `Блок ${b.id}: штрихов нет.`;
  try {
    const r = checkRoundTrip(b.strokes);
    const steps = b.strokes.map((s) => Math.log2(s.quantStep));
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
