// The Russian words of the app. The type of this dictionary is the type of every other one: a key missing in
// en.ts (or an extra one) does not compile. The viewer page has a dictionary of its own (viewer/i18n.ts).

import { ruPlural } from './plural';

/** A stored word or the whole pass that did not fit the page. */
const notInserted = (many: boolean) => (many ? 'Фраза не вставлена' : 'Слово не вставлено');

export const ru = {
  /** The name of the language in itself: the item of "Меню" that switches to it. */
  selfName: 'Русский',

  app: {
    loading: 'Загрузка…',
  },

  tools: {
    menu: 'Меню',
    select: 'Выбор',
    exitFocus: 'Выйти из фокуса',
    undo: 'Отменить',
    redo: 'Повторить',
    paste: 'Вставить',
    penStyle: 'Стиль пера',
    selectAll: 'Выделить всё',
    quickPen: 'Быстрое перо',
    pen: 'Перо',
    eraser: 'Ластик',
    lasso: 'Лассо',
    newCanvas: 'Новый canvas',
    newText: 'Новый текст',
    width: (w: number) => `Толщина ${w}`,
    /** In the order of COLORS (app/scene.ts). */
    colors: ['Чёрный', 'Синий', 'Красный', 'Зелёный'] as [string, string, string, string],
    keyboard: 'Клавиатура',
    copy: 'Копировать',
    cut: 'Вырезать',
    duplicate: 'Дублировать',
    deleteWord: 'Удалить слово',
    show: 'Показать',
    diagnostics: 'Диагностика',
    focus: 'Фокус',
    toCanvas: 'В новый canvas',
    delete: 'Удалить',
  },

  language: {
    loading: 'Идёт загрузка: переключите язык чуть позже',
    notSaved: 'Язык не переключён: правки не сохранены на этом устройстве',
    showBusy: 'Язык не переключён: кадры показа ещё отправляются',
    showNotSaved: 'Язык не переключён: показ не сохраняется на устройстве',
    notStored: 'Язык не переключён: выбор не сохраняется на этом устройстве',
  },

  page: {
    userTitle: 'Моя страница',
    testTitle: 'Тестовая страница К-5',
    /** The largest page, as the messages name it. */
    ceiling: (side: number) => `${side.toLocaleString('ru-RU')} × ${side.toLocaleString('ru-RU')}`,
    migrated: 'Рисунки шага 0 перенесены на страницу',
    saveErrorPrefix: 'Ошибка сохранения',
    testBack: 'Вернуться к своей странице',
    testOpen: 'Открыть тестовую страницу К-5',
    testOpened: (title: string, canvases: number) => `${title}: ${canvases} canvas.`,
    noStorage: (e: string) => `IndexedDB недоступна: ${e}. Изменения не сохраняются.`,
    pageMissing: (id: string) => `страница ${id} не найдена в базе`,
    openFailed: (e: string) => `Не удалось открыть страницу: ${e}. Изменения в этой сессии не сохраняются.`,
    samePageId: 'у страницы в файле тот же pageId, что у тестовой страницы К-5',
    testNoStorage: (e: string) => `IndexedDB недоступна: ${e}`,
    testLoading: (done: number, total: number) => `Загрузка тестовой страницы: ${done} / ${total}`,
    testUnreadable: (e: string) => `Тестовая страница не прочиталась, создаю заново: ${e}`,
    testGenerating: (i: number, total: number) => `Генерация тестовой страницы: canvas ${i} / ${total}`,
    testSaving: 'Сохранение тестовой страницы…',
    testNotSaved: (e: string) => `Тестовая страница не сохранилась: ${e}`,
    blockInkBroken: (id: string, e: string) => `Блок ${id}: не удалось прочитать .ink (${e})`,
    textBroken: (id: string, e: string) => `Текстовый блок ${id}: не удалось прочитать содержимое (${e})`,
    annotationsBroken: (e: string) => `Аннотации: не удалось прочитать .ink (${e})`,
  },

  refuse: {
    blockReadOnly: 'Блок не прочитался и открыт только для просмотра',
    annotationsReadOnly: 'Аннотации не прочитались и открыты только для просмотра',
    notHere: (ceiling: string) => `Здесь нельзя: страница не больше ${ceiling}`,
    notSo: (ceiling: string) => `Так нельзя: страница не больше ${ceiling}`,
    taller: (ceiling: string) => `Так нельзя: текст станет выше, а страница не больше ${ceiling}`,
    brokenEdges: 'Блок не прочитался: его левую и верхнюю границу менять нельзя',
    strokeNotSaved: (ceiling: string) => `Штрих не сохранён: страница не больше ${ceiling}`,
    insertFailed: 'Не удалось вставить',
    wordsNotInserted: (many: boolean, ceiling: string) => `${notInserted(many)}: страница не больше ${ceiling}`,
    typedNotInserted: (word: string, ceiling: string) => `Слово «${word}» не вставлено: страница не больше ${ceiling}`,
    dashNoSplit: 'Прочерк не делит слово: чернила нужны по обе его стороны',
    notSplit: (ceiling: string) => `Слово не разбито: страница не больше ${ceiling}`,
  },

  zone: {
    split: 'Прочерк под сплошной линией разобьёт слово в этом месте',
    replace: 'Напишите слово заново — оно заменит выбранное',
    write: 'Пишите здесь — после паузы слова встанут на место курсора',
    space: 'Прочерк под сплошной линией — пробел, он сразу вставляет написанное',
  },

  clipboard: {
    empty: 'Буфер: пуст',
    holds: (what: string) => `Буфер: ${what}`,
    fromLastRun: (what: string) => `Буфер: ${what}, с прошлого запуска`,
    nothing: 'пуст',
    blocks: (n: number) => `блоков ${n}`,
    canvasItems: (n: number) => `элементов canvas ${n}`,
    words: (n: number) => `слов ${n}`,
    notStored: (e: string) => `Буфер: не сохранился на устройстве (${e})`,
    written: (what: string, width: number, height: number, kb: string, withText: boolean) =>
      `Буфер: ${what}; в системный буфер: PNG ${width}×${height}, ${kb} КБ${withText ? ' и текст' : ''}`,
    notWritten: (what: string, reason: string) => `Буфер: ${what}; в системный буфер не записан (${reason})`,
    noApi: 'в этом браузере нет записи в системный буфер',
    noBlockSurface: 'не удалось создать холст для картинки блока',
    noBlockPng: 'браузер не смог закодировать блок в PNG',
    noBounds: 'нечего рисовать: у выделенного нет границ',
    noItemsSurface: 'не удалось создать холст для картинки выделенного',
    noItemsPng: 'браузер не смог закодировать выделенное в PNG',
    noWords: 'нечего рисовать: нет слов',
    noWordSurface: 'не удалось создать холст для картинки слова',
    noWordPng: 'браузер не смог закодировать слово в PNG',
  },

  snapshot: {
    empty: 'нечего показывать: область содержимого пуста',
    noSurface: 'не удалось создать холст для кадра',
    noPng: 'браузер не смог закодировать кадр в PNG',
    failed: (e: string) => `Кадр не получился: ${e}`,
    shareFailed: (reason: string) => `«Поделиться» не сработало: ${reason}`,
    cancelled: 'Отправка кадра отменена',
    shared: 'Кадр отдан',
    downloaded: (name: string) => `Кадр скачан: ${name}`,
    lineNone: 'Последний кадр: нет',
    line: (width: number, height: number, kb: string, drawMs: number, encodeMs: number, how: string, note: string) =>
      `Последний кадр: ${width}×${height} px, ${kb} КБ, рисование ${drawMs} мс + PNG ${encodeMs} мс; ${how}${note ? ` (${note})` : ''}`,
    delivery: {
      shared: 'отдан в «Поделиться»',
      downloaded: 'скачан',
      cancelled: 'отменён',
      failed: 'не удался',
      relay: 'для реле (см. строку показа)',
    },
  },

  show: {
    start: 'Начать показ',
    shareFrame: 'Поделиться кадром',
    copyLink: 'Скопировать ссылку',
    shareLink: 'Поделиться ссылкой',
    qr: 'QR-код',
    end: 'Завершить показ',
    running: (status: string) => `Показ идёт: ${status}`,
    offline: 'нет связи',
    sent: (n: number) => `${n} отправлено`,
    queued: (n: number) => `${n} в очереди`,

    unknownError: 'неизвестная ошибка',
    relayOffline: 'нет связи с реле',
    relayUnauthorized: 'реле не приняло ключ владельца',
    relayForbidden: 'реле не приняло секрет показа',
    relayEnded: 'показ уже завершён или истёк',
    relayTooLarge: 'кадр больше предела реле',
    relayTooMany: 'в показе уже наибольшее число кадров',
    relayNotConfigured: 'адрес реле не задан в сборке',
    relayStatus: (status: number | undefined) => `реле ответило ошибкой${status ? ` ${status}` : ''}`,

    diagLive: (status: string, dropped: number) => `Показ: идёт, ${status}${dropped ? `; не отправлено: ${dropped}` : ''}`,
    diagNone: 'Показ: нет',
    diagKey: (set: boolean) => `Ключ владельца реле: ${set ? 'задан' : 'не задан'}`,
    diagLast: (n: number, ms: number, attempts: number) =>
      `Последний кадр на реле: №${n}, от нажатия до ответа реле ${ms} мс${attempts > 1 ? ` (попыток ${attempts})` : ''}`,

    notPersisted: 'Показ не сохраняется на устройстве: после перезапуска приложения он пропадёт',
    unreadable: 'Не удалось прочитать сохранённый показ',
    expired: 'Прежний показ закончился по сроку хранения',
    alreadyEnded: 'Прежний показ уже завершён',
    endedWhileCapturing: 'Показ закончился, пока снимался кадр: кадр не отправлен',
    queueFull: (max: number) => `В очереди уже ${max} кадров, новый не взят: дождитесь связи`,
    linkCopied: 'Ссылка скопирована',
    copyFailed: 'Не удалось скопировать: ссылка показана в меню, выделите её',
    shareLinkFailed: 'Не удалось поделиться: скопируйте ссылку',
    started: 'Показ начат. Ссылка для зрителей — в меню показа',
    notStarted: (why: string) => `Показ не начат: ${why}`,
    keyNotSaved: 'Ключ не сохранился на устройстве: при следующем показе его придётся вставить снова',
    keyRemoved: 'Ключ владельца удалён с этого устройства',
    notEnded: (why: string) => `Показ не завершён: ${why}. Он идёт, попробуйте ещё раз`,
    ended: 'Показ завершён, кадры у зрителей удалены',
    reset: (why: string, lost: number) =>
      `Кадр не отправлен: ${why}. Показ сброшен${
        lost > 0 ? `, ещё ${lost} ${ruPlural(lost, 'кадр', 'кадра', 'кадров')} в очереди ${ruPlural(lost, 'потерян', 'потеряны', 'потеряны')}` : ''
      }. Начните новый показ`,
    frameDropped: (why: string, restGoOn: boolean) => `Кадр не отправлен: ${why}.${restGoOn ? ' Остальные кадры уходят' : ''}`,

    confirmEnd: (queued: number) =>
      `Завершить показ? Реле удалит все кадры, и зрители потеряют ленту. Отменить нельзя.${
        queued > 0 ? ` Ещё не отправлено кадров: ${queued}, они пропадут.` : ''
      }`,
    keyTitle: 'Ключ владельца реле',
    keyRetry: 'Реле не приняло ключ. Вставьте его ещё раз (возможно, ключ сменили).',
    keyAsk: 'Вставьте ключ один раз: он сохранится на этом устройстве, и больше его спрашивать не будут.',
    cancel: 'Отмена',
    qrTooLong: 'Ссылка слишком длинная для QR-кода: скопируйте её',
    qrClose: 'Нажмите, чтобы закрыть',
  },

  pult: {
    holdHint: 'Удерживайте, чтобы отправить кадр',
    send: 'Отправить кадр (удерживать)',
    offline: 'нет связи',
    sent: (n: number) => `отправлено: ${n}`,
    queued: (n: number) => `в очереди: ${n}`,
    sending: 'отправка…',
    window: (status: string) => `Окно показа: ${status}`,
  },

  diag: {
    close: 'Закрыть диагностику',
    checkSave: 'Проверить сохранение',
    clearData: 'Очистить данные',
    forgetKey: 'Забыть ключ реле',
    forgetKeyTitle: 'Реле снова спросит ключ при «Начать показ»',
    exportPage: 'Выгрузить .wbpage',
    importPage: 'Загрузить .wbpage',

    pointer: (type: string) => `Указатель: ${type}`,
    pressure: (p: string, tiltX: string, tiltY: string) => `Давление: ${p}   Наклон X/Y: ${tiltX} / ${tiltY}`,
    coalesced: (supported: boolean, avg: string) => `getCoalescedEvents: ${supported ? 'есть' : 'нет'}   coalesced/событие: ${avg}`,
    penEvents: (rate: number) => `События пера: ${rate} /с`,
    eventToFrame: (mean: string, p95: string, n: number) => `Событие → кадр: среднее ${mean} мс, p95 ${p95} мс (n=${n})`,
    fps: (fps: number, window: number, interval: string, work: string) =>
      `FPS: ${fps}   Самый долгий кадр (из ${window}): интервал ${interval} мс, работа ${work} мс`,
    previews: (count: number, mb: string, budget: string, queued: number, building: boolean) =>
      `Превью: ${count} в памяти, ${mb} МБ из ${budget}; в очереди ${queued}${building ? ', строится' : ''}`,
    pageScale: (s: string) => `Масштаб страницы: ×${s}`,
    innerScale: (s: string) => `   внутри блока: ×${s}`,
    page: (title: string, blocks: number, w: number, h: number, x: number, y: number, annotations: number, drawn: number) =>
      `Страница: ${title}, блоков ${blocks}, границы ${w}×${h} (x ${x}, y ${y}), аннотаций ${annotations} (отрисовано ${drawn})`,
    blockStrokes: (strokes: number, drawn: number) => `Штрихов в блоке: ${strokes}, отрисовано в кадре: ${drawn}`,
    blockText: (words: number, lines: number) => `, слов ${words}, строк ${lines}`,
    notInFocus: 'Не в фокусе',
    unsaved: (pending: boolean, memoryOnly: boolean) => `Несохранённые изменения: ${pending ? 'да' : 'нет'}${memoryOnly ? ' (страница не сохраняется)' : ''}`,
    device: (id: string) => `Устройство: ${id}`,

    checkFirst: 'Сначала войдите в фокус блока и нарисуйте штрихи.',
    checkNone: (id: string) => `Блок ${id}: штрихов нет.`,
    checkBlock: (id: string, strokes: number, points: number, bytes: number) =>
      `Блок ${id}: штрихов ${strokes}, точек ${points}, ${bytes} ${ruPlural(bytes, 'байт', 'байта', 'байт')}`,
    checkQuant: (min: number, max: number) => `quantStep: от 2^${min} до 2^${max}`,
    checkDeviation: (steps: string, ok: boolean) => `Макс. отклонение: ${steps} quantStep — ${ok ? 'OK (≤ 0.5)' : 'ПРЕВЫШЕНО (> 0.5)'}`,
    checkError: (e: string) => `Ошибка: ${e}`,

    confirmClear: (title: string) => `Удалить все штрихи и аннотации на странице «${title}»? Блоки останутся. Отменить нельзя.`,
    cleared: 'Данные очищены.',
    clearFailed: 'Не удалось сохранить очистку (см. диагностику).',
  },

  shell: {
    sw: {
      insecure: 'нет — страница открыта не по HTTPS, без сети не запустится',
      unsupported: 'нет — браузер не поддерживает Service Worker',
      dev: 'нет — режим разработки (npm run dev)',
      registering: 'регистрируется…',
      active: 'да, оболочка в кэше',
      error: 'ошибка',
    },
    version: (v: string) => `Версия: ${v}`,
    offline: (state: string, error: string | undefined) => `Офлайн (Service Worker): ${state}${error ? `: ${error}` : ''}`,
    updateWaiting: 'Доступна новая версия — применится при перезапуске',
    storage: (persisted: boolean | null) =>
      `Постоянное хранилище: ${persisted === null ? 'API нет' : persisted ? 'да' : 'нет (браузер может удалить данные)'}`,
    launch: (standalone: boolean) => `Запуск: ${standalone ? 'установленное приложение' : 'вкладка браузера'}`,
  },

  install: {
    ios: 'iPad / iPhone, Safari: «Поделиться» → «На экран „Домой“» → «Добавить».',
    android: 'Android, Chrome: меню ⋮ → «Установить приложение» (или «Добавить на главный экран»).',
    text: (how: string) => `Установите приложение на домашний экран — из вкладки браузер может удалить данные. ${how}`,
    close: 'Закрыть',
  },

  transfer: {
    shareFile: 'Поделиться файлом',
    notLoaded: 'Страница ещё не загружена.',
    preparing: 'Готовлю файл…',
    info: (name: string, kb: string, blocks: number) => `${name}: ${kb} КБ, блоков ${blocks}`,
    exported: (info: string) => `Выгружено: ${info}`,
    exportCancelled: 'Выгрузка отменена.',
    ready: (info: string) => `Файл готов (${info}). Нажмите кнопку со значком «Поделиться» (стрелка вверх).`,
    downloaded: (info: string) => `Скачано: ${info}`,
    exportFailed: (e: string) => `Не удалось выгрузить: ${e}`,
    shareFailed: (e: string, name: string) => `Поделиться не удалось (${e}), файл скачан: ${name}`,
    replaceCurrent: (current: string, currentBlocks: number, title: string, blocks: number) =>
      `Текущая страница «${current}» (блоков: ${currentBlocks}) будет заменена страницей «${title}» из файла (блоков: ${blocks}). Отменить нельзя. Продолжить?`,
    replace: (title: string, blocks: number) => `Текущая страница будет заменена страницей «${title}» из файла (блоков: ${blocks}). Продолжить?`,
    importCancelled: 'Загрузка отменена.',
    imported: (file: string, title: string, blocks: number, errors: boolean) =>
      `Загружено из ${file}: «${title}», блоков ${blocks}.${errors ? ' Есть ошибки — см. выше.' : ''}`,
    importFailed: (e: string) => `Файл не загружен: ${e}`,
  },

  wbpage: {
    unreadable: (e: string) => `не удалось прочитать архив: ${e}`,
    noManifest: (file: string) => `в архиве нет ${file}`,
    notJson: (file: string, e: string) => `${file} — не JSON: ${e}`,
    newer: (version: number, supported: number) => `файл записан более новой версией формата (схема ${version}), поддерживается схема ${supported}`,
    badSchema: (file: string, e: string) => `${file} не соответствует схеме: ${e}`,
    reservedId: (id: string) => `id объекта "${id}" зарезервирован`,
    flowId: (id: string) => `id объекта "${id}" недопустим: окончание .flow зарезервировано`,
    noAnnotations: (file: string) => `в архиве нет файла аннотаций ${file}`,
    noFile: (file: string, id: string) => `в архиве нет файла ${file} объекта ${id}`,
  },

  zip: {
    duplicate: (name: string) => `повторяющееся имя в архиве: ${name}`,
    tooLarge: 'архив слишком велик (zip64 не поддерживается)',
    notZip: 'файл не является zip-архивом',
    multiDisk: 'многотомные zip-архивы не поддерживаются',
    zip64: 'zip64 не поддерживается',
    badDirectory: 'повреждён каталог zip-архива',
    encrypted: (name: string) => `зашифрованный файл в архиве: ${name}`,
    badHeader: (name: string) => `повреждён заголовок файла ${name}`,
    outOfBounds: (name: string) => `файл ${name} выходит за пределы архива`,
    inflate: (name: string, e: string) => `не удалось распаковать ${name}: ${e}`,
    method: (method: number, name: string) => `метод сжатия ${method} не поддерживается (${name})`,
    size: (name: string, got: number, want: number) => `неверный размер файла ${name}: ${got} вместо ${want}`,
    crc: (name: string) => `неверная контрольная сумма (CRC-32) файла ${name}`,
  },
};

export type AppStrings = typeof ru;
