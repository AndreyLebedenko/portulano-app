// The words of the viewer page (view.html) in the language of the viewer's browser: Russian if that is the first
// language of the browser's list we have a translation for, otherwise English. Pure: the page reads
// navigator.languages and passes the list in, so the model and the tests need no browser.

export interface ViewerStrings {
  /** The title of the page and of the tab. */
  title: string;
  download: string;
  /** The button that jumps to the last frame (shown while an earlier one is open). */
  newFrame: string;
  /** The alternative text of the big frame. */
  frameAlt: string;
  /** The accessible name of the thumbnail of frame `n`. */
  thumbLabel(n: number): string;
  /** The strip's text while the show is live. */
  live: string;
  /** "Frame `index` of `total`" (the position in the ribbon, counted from 1). */
  counter(index: number, total: number): string;
  connecting: string;
  offline: string;
  /** Connected, but the show has no frame yet. */
  waitingFirst: string;
  ended: string;
  notFound: string;
  error: string;
}

export const ru: ViewerStrings = {
  title: 'Показ',
  download: 'Скачать',
  newFrame: 'Новый кадр →',
  frameAlt: 'Кадр показа',
  thumbLabel: (n) => `Кадр ${n}`,
  live: '● в эфире',
  counter: (index, total) => `Кадр ${index} из ${total}`,
  connecting: 'Подключение…',
  offline: 'Нет связи — переподключаюсь…',
  waitingFirst: 'Ждём первый кадр…',
  ended: 'Показ завершён. Кадры удалены.',
  notFound: 'Показ не найден: ссылка неверна или показ уже завершён.',
  error: 'Страница не может подключиться: адрес реле не задан.',
};

// Typed as ViewerStrings: a key missing here (or extra) does not compile.
export const en: ViewerStrings = {
  title: 'Show',
  download: 'Download',
  newFrame: 'New frame →',
  frameAlt: 'Show frame',
  thumbLabel: (n) => `Frame ${n}`,
  live: '● Live',
  counter: (index, total) => `Frame ${index} of ${total}`,
  connecting: 'Connecting…',
  offline: 'No connection — reconnecting…',
  waitingFirst: 'Waiting for the first frame…',
  ended: 'The show has ended. Frames deleted.',
  notFound: 'Show not found: the link is wrong or the show has already ended.',
  error: "The page can't connect: relay address is not set.",
};

export type ViewerLang = 'ru' | 'en';

export const dictionaries: Readonly<Record<ViewerLang, ViewerStrings>> = { ru, en };

/**
 * The language for a list of browser languages (navigator.languages, best first): the first one we translate
 * (by its primary subtag: "ru", "RU-ru", "ru_RU" are Russian, "en-GB" is English); English if there is none.
 * ['de', 'ru'] is Russian, ['en-GB', 'ru'] is English, [] is English.
 */
export function pickLanguage(languages: readonly string[]): ViewerLang {
  for (const tag of languages) {
    const primary = tag.trim().toLowerCase().split(/[-_]/)[0];
    if (primary === 'ru' || primary === 'en') return primary;
  }
  return 'en';
}

/** The browser's languages: navigator.languages, or the single navigator.language when the list is absent. */
export function browserLanguages(nav: { languages?: readonly string[]; language?: string }): readonly string[] {
  if (nav.languages && nav.languages.length > 0) return nav.languages;
  return nav.language ? [nav.language] : [];
}
