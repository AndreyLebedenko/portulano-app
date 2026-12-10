import './style.css';
import { App } from './app/app';
import { showInstallBanner } from './app/installBanner';
import { localizePage } from './app/localize';
import { PageTransfer } from './app/pageTransfer';
import { isStandalone, startShell } from './app/shell';
import { shellDiagLines } from './app/swClient';
import { chooseLanguage, setLanguage, storedLanguage } from './i18n';

// The language first (Р-4.6): everything built after this takes its words from it.
setLanguage(chooseLanguage(storedLanguage(), navigator));
localizePage();

// A waiting shell update is applied here, before the app starts (Р-4.4).
const shell = await startShell();
if (!shell.reloading) {
  const app = new App();
  const standalone = isStandalone();
  app.diagExtra = () => shellDiagLines(__APP_VERSION__, shell.status, standalone);
  new PageTransfer(app.transferHost(), document.getElementById('export-page')!, document.getElementById('import-page')!);
  showInstallBanner(standalone);
}
