import { describe, expect, it } from 'vitest';
import { installPlatform, installText } from '../src/app/installBanner';
import { exportFileName } from '../src/app/pageTransfer';

describe('export file name', () => {
  const day = new Date(2026, 10, 22, 13, 5);
  it('is the page title, with characters not allowed in file names replaced', () => {
    expect(exportFileName('Моя страница', day)).toBe('Моя страница.wbpage');
    expect(exportFileName('a/b:c*?"<>|', day)).toBe('a_b_c______.wbpage');
  });
  it('falls back to the date for an empty title', () => {
    expect(exportFileName('  ', day)).toBe('2026-11-22.wbpage');
    expect(exportFileName('...', day)).toBe('2026-11-22.wbpage');
  });
  it('drops trailing dots and spaces of the title', () => {
    expect(exportFileName('Страница. ', day)).toBe('Страница.wbpage');
    expect(exportFileName('Итоги...', day)).toBe('Итоги.wbpage');
    expect(exportFileName('v1.2 план', day)).toBe('v1.2 план.wbpage');
  });
});

describe('install banner platform', () => {
  it('iPadOS Safari (desktop UA + touch), iPhone, Android, desktop', () => {
    const ipad = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
    expect(installPlatform(ipad, 5)).toBe('ios');
    expect(installPlatform(ipad, 0)).toBe('other'); // a Mac
    expect(installPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 5)).toBe('ios');
    expect(installPlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8)', 5)).toBe('android');
    expect(installText('ios')).toContain('На экран „Домой“');
    expect(installText('android')).toContain('Установить приложение');
    expect(installText('other')).toMatch(/Домой.*Установить приложение/);
  });
});
