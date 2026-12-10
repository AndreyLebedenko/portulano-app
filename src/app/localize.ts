// The words of the elements that index.html lays out (it has none of its own), and the language of the
// document. The rest of the interface takes its words where it is built.

import { lang, t } from '../i18n';

export function localizePage(): void {
  const el = (id: string) => document.getElementById(id)!;
  document.documentElement.lang = lang;
  el('hint').textContent = t.app.loading;
  const close = el('diag-close');
  close.title = t.diag.close;
  close.setAttribute('aria-label', t.diag.close);
  el('check-save').textContent = t.diag.checkSave;
  el('clear-data').textContent = t.diag.clearData;
  el('test-page').textContent = t.page.testOpen;
  const forget = el('forget-key');
  forget.textContent = t.diag.forgetKey;
  forget.title = t.diag.forgetKeyTitle;
  el('export-page').textContent = t.diag.exportPage;
  el('import-page').textContent = t.diag.importPage;
}
