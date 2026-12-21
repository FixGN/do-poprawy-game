import { registerSW } from 'virtual:pwa-register';
import './styles.css';
import { loadCustomPacks, loadProgress, validatePack } from './storage';
import { AppUI } from './ui';

registerSW({ immediate: true });

async function boot(): Promise<void> {
  const appEl = document.getElementById('app');
  if (!appEl) {
    return;
  }

  try {
    const response = await fetch('./packs/b2-pack-1.json');
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const raw: unknown = await response.json();
    const validated = validatePack(raw);
    if (!validated.ok) {
      throw new Error(validated.error);
    }

    const customPacks = loadCustomPacks();
    const progress = loadProgress();
    const ui = new AppUI(appEl, validated.pack, customPacks, progress);
    ui.mount();
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Nieznany błąd';
    appEl.innerHTML = `
      <div class="app-shell" style="padding: 24px;">
        <div class="paper-doc">
          <h1 class="doc-title">Błąd ładowania pakietu</h1>
          <p class="doc-paragraph">Не удалось загрузить файл заданий <code>packs/b2-pack-1.json</code> (${msg}).</p>
        </div>
      </div>
    `;
  }
}

void boot();
