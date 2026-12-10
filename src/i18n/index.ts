// The language of the app (Р-4.6): Russian or English. By the browser's list as the viewer page does it
// (viewer/i18n.ts, pickLanguage), unless the author picked one in "Меню": that choice is kept on the device.
//
// `t` is the dictionary of the current language. It is set once, before the app is built (main.ts); switching
// restarts the app (app/languageSwitch.ts). So read `t` where a text is used, never at the top level of a module.

import { browserLanguages, pickLanguage, type ViewerLang } from '../viewer/i18n';
import { en } from './en';
import { ru, type AppStrings } from './ru';

export type { AppStrings } from './ru';
export type Lang = ViewerLang;

export const dictionaries: Readonly<Record<Lang, AppStrings>> = { ru, en };

/** Russian until `setLanguage` (the tests of the Russian texts rely on it; the app always sets it). */
export let lang: Lang = 'ru';
export let t: AppStrings = ru;

export function setLanguage(l: Lang): void {
  lang = l;
  t = dictionaries[l];
}

/** localStorage key of the language picked by hand. */
export const LANG_KEY = 'whiteboard-language';

/** The language to start with: the stored choice, else by the browser's languages. */
export function chooseLanguage(stored: string | null, nav: Parameters<typeof browserLanguages>[0]): Lang {
  return stored === 'ru' || stored === 'en' ? stored : pickLanguage(browserLanguages(nav));
}

/** The stored choice; null when there is none or the storage is not available. */
export function storedLanguage(storage: () => Pick<Storage, 'getItem'> = () => localStorage): string | null {
  try {
    return storage().getItem(LANG_KEY);
  } catch {
    return null;
  }
}

/** Keeps the choice on the device; false when it could not be written. */
export function storeLanguage(l: Lang, storage: () => Pick<Storage, 'setItem'> = () => localStorage): boolean {
  try {
    storage().setItem(LANG_KEY, l);
    return true;
  } catch {
    return false;
  }
}
