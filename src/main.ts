import './style.css';
import { App } from './app/app';
import { showInstallBanner } from './app/installBanner';
import { PageTransfer } from './app/pageTransfer';
import { isStandalone, startShell } from './app/shell';
import { shellDiagLines } from './app/swClient';

// A waiting shell update is applied here, before the app starts (Р-4.4).
const shell = await startShell();
if (!shell.reloading) {
  const app = new App();
  const standalone = isStandalone();
  app.diagExtra = () => shellDiagLines(__APP_VERSION__, shell.status, standalone);
  new PageTransfer(app.transferHost(), document.getElementById('export-page')!, document.getElementById('import-page')!);
  showInstallBanner(standalone);
}
