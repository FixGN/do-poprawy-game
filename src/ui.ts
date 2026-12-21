import {
  applyEvaluationToProgress,
  applyVengefulRequeue,
  buildShiftQueue,
  computeShiftDurationSeconds,
  evaluateDocument,
  getDailyExamRecords,
  getPackProgress,
  getPendingVengefulCount,
  getUnlockedRules,
  indexPack,
  recordExamResult,
  type PackIndex
} from './engine';
import { ICONS } from './icons';
import {
  deleteCustomPack,
  downloadJson,
  resetProgress,
  saveCustomPack,
  saveProgress,
  validatePack,
  validateProgress
} from './storage';
import type {
  ContentPack,
  EvaluationResult,
  GameDocument,
  GameMode,
  ProgressState,
  ShiftQueueItem,
  StampAction,
  TokenSegment
} from './types';

type ViewMode = 'hub' | 'shift' | 'summary';
type ModalTab = 'pack' | 'progress';

interface ShiftState {
  dayNumber: number;
  queue: ShiftQueueItem[];
  index: number;
  selections: Record<string, string>;
  activeTokenId: string | null;
  evaluation: EvaluationResult | null;
  chosenStamp: StampAction | null;
  score: number;
  streak: number;
  cleanDocs: number;
  totalChecked: number;
  upomnieniaCount: number;
  appearances: Record<string, number>;
  examEligible: boolean;
  isNewDailyBest: boolean;
  deadlineMs: number | null;
  remainingSec: number;
  timedOut: boolean;
}

export class AppUI {
  private root: HTMLElement;
  private builtInPack: ContentPack;
  private customPacks: ContentPack[];
  private activePack: ContentPack;
  private packIndex: PackIndex;
  private progress: ProgressState;

  private view: ViewMode = 'hub';
  private shift: ShiftState | null = null;
  private timerId: number | null = null;

  private codexOpen = false;
  private codexSectionFilter: number | 'all' = 'all';
  private codexShowAllDays = false;
  private highlightedRuleId: string | null = null;

  private jsonModalOpen = false;
  private jsonModalTab: ModalTab = 'pack';
  private jsonStatus: { ok: boolean; text: string } | null = null;
  private resetConfirmArmed = false;

  constructor(
    root: HTMLElement,
    builtInPack: ContentPack,
    customPacks: ContentPack[],
    progress: ProgressState
  ) {
    this.root = root;
    this.builtInPack = builtInPack;
    this.customPacks = customPacks;
    this.progress = progress;
    this.activePack = this.resolveActivePack();
    this.packIndex = indexPack(this.activePack);
  }

  private getAllPacks(): ContentPack[] {
    return [this.builtInPack, ...this.customPacks.filter((p) => p.id !== this.builtInPack.id)];
  }

  private resolveActivePack(): ContentPack {
    const found = this.getAllPacks().find((p) => p.id === this.progress.activePackId);
    if (found) {
      return found;
    }
    this.progress.activePackId = this.builtInPack.id;
    saveProgress(this.progress);
    return this.builtInPack;
  }

  public mount(): void {
    this.render();
  }

  private isCodexBlocked(): boolean {
    return this.view === 'shift' && this.progress.mode === 'egzamin';
  }

  private setMode(mode: GameMode): void {
    if (this.progress.mode === mode) {
      return;
    }
    this.progress.mode = mode;
    saveProgress(this.progress);

    if (this.shift && this.view === 'shift') {
      if (mode === 'stazysta') {
        this.stopTimer();
        this.shift.deadlineMs = null;
        this.shift.examEligible = false;
      } else {
        this.codexOpen = false;
        if (!this.shift.evaluation && !this.shift.timedOut) {
          const secs = this.shift.remainingSec > 0 ? this.shift.remainingSec : computeShiftDurationSeconds(this.shift.queue.length);
          this.shift.remainingSec = secs;
          this.shift.deadlineMs = Date.now() + secs * 1000;
          this.startTimer();
        }
      }
    }
    this.render();
  }

  private startShift(dayNumber: number): void {
    const queue = buildShiftQueue(this.activePack, dayNumber, this.progress);
    if (queue.length === 0) {
      return;
    }
    const duration = computeShiftDurationSeconds(queue.length);
    const isEgzamin = this.progress.mode === 'egzamin';

    this.shift = {
      dayNumber,
      queue,
      index: 0,
      selections: {},
      activeTokenId: null,
      evaluation: null,
      chosenStamp: null,
      score: 0,
      streak: 0,
      cleanDocs: 0,
      totalChecked: 0,
      upomnieniaCount: 0,
      appearances: {},
      examEligible: isEgzamin,
      isNewDailyBest: false,
      deadlineMs: isEgzamin ? Date.now() + duration * 1000 : null,
      remainingSec: duration,
      timedOut: false
    };

    this.view = 'shift';
    this.codexSectionFilter = dayNumber;
    this.highlightedRuleId = null;
    if (isEgzamin) {
      this.codexOpen = false;
      this.startTimer();
    } else {
      this.stopTimer();
    }
    this.render();
  }

  private startTimer(): void {
    this.stopTimer();
    if (this.progress.mode !== 'egzamin' || !this.shift || this.shift.deadlineMs === null) {
      return;
    }
    this.timerId = window.setInterval(() => {
      if (!this.shift || this.shift.deadlineMs === null) {
        this.stopTimer();
        return;
      }
      const left = Math.max(0, Math.ceil((this.shift.deadlineMs - Date.now()) / 1000));
      this.shift.remainingSec = left;
      const timerEl = document.getElementById('hud-timer-value');
      if (timerEl) {
        timerEl.textContent = this.formatTime(left);
      }
      const pillEl = document.getElementById('hud-timer-pill');
      if (pillEl) {
        pillEl.classList.toggle('urgent', left <= 30);
      }
      if (left <= 0) {
        this.shift.timedOut = true;
        this.stopTimer();
        this.finishShift();
      }
    }, 1000);
  }

  private stopTimer(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
  }

  private leaveShift(): void {
    this.stopTimer();
    this.shift = null;
    this.view = 'hub';
    this.render();
  }

  private openCodex(ruleId?: string): void {
    if (this.isCodexBlocked()) {
      return;
    }

    this.codexOpen = true;
    if (ruleId) {
      this.highlightedRuleId = ruleId;
      const ruleDay = this.packIndex.dayByRuleId.get(ruleId);
      if (ruleDay !== undefined) {
        this.codexSectionFilter = ruleDay;
        if (this.shift && ruleDay > this.shift.dayNumber) {
          this.codexShowAllDays = true;
        }
      }
    }
    this.render();

    if (ruleId) {
      const target = document.getElementById(`rule-${ruleId}`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }

  private toggleCodex(): void {
    if (this.isCodexBlocked()) {
      return;
    }
    if (this.codexOpen) {
      this.codexOpen = false;
      this.render();
    } else {
      this.openCodex();
    }
  }

  private submitStamp(stamp: StampAction): void {
    if (!this.shift || this.shift.evaluation) {
      return;
    }
    const item = this.shift.queue[this.shift.index];
    const doc = this.packIndex.docById.get(item.docId);
    if (!doc) {
      return;
    }

    const result = evaluateDocument(doc, this.shift.selections, stamp);
    this.shift.evaluation = result;
    this.shift.chosenStamp = stamp;
    this.shift.activeTokenId = null;
    this.shift.totalChecked += 1;

    if (result.passed) {
      this.shift.cleanDocs += 1;
      this.shift.streak += 1;
      this.shift.score += 100 + Math.min(50, (this.shift.streak - 1) * 15);
    } else {
      this.shift.streak = 0;
      const slipCount = result.violations.length + (result.stampError ? 1 : 0);
      this.shift.upomnieniaCount += slipCount;
      this.shift.score = Math.max(0, this.shift.score - 30 * Math.max(1, slipCount));
    }

    const docProgress = applyEvaluationToProgress(
      this.progress,
      this.activePack.id,
      doc.id,
      result.passed
    );

    const prevCount = this.shift.appearances[doc.id] ?? 0;
    const newCount = prevCount + 1;
    this.shift.appearances[doc.id] = newCount;

    applyVengefulRequeue(this.shift.queue, this.shift.index, item, docProgress, newCount);
    saveProgress(this.progress);
    this.render();
  }

  private nextDocument(): void {
    if (!this.shift) {
      return;
    }
    if (this.shift.index + 1 >= this.shift.queue.length) {
      this.finishShift();
      return;
    }
    this.shift.index += 1;
    this.shift.selections = {};
    this.shift.activeTokenId = null;
    this.shift.evaluation = null;
    this.shift.chosenStamp = null;
    this.render();
  }

  private finishShift(): void {
    if (!this.shift) {
      return;
    }
    this.stopTimer();

    if (this.progress.mode === 'egzamin' && !this.shift.timedOut && this.shift.remainingSec > 0) {
      this.shift.score += Math.round(this.shift.remainingSec * 0.5);
    }

    const packProg = getPackProgress(this.progress, this.activePack.id);
    const accuracy =
      this.shift.totalChecked > 0
        ? Math.round((this.shift.cleanDocs / this.shift.totalChecked) * 100)
        : 0;

    const prev = packProg.days[this.shift.dayNumber];
    packProg.days[this.shift.dayNumber] = {
      completed: true,
      bestScore: Math.max(prev?.bestScore ?? 0, this.shift.score),
      bestAccuracy: Math.max(prev?.bestAccuracy ?? 0, accuracy),
      shiftsCompleted: (prev?.shiftsCompleted ?? 0) + 1
    };

    if (this.progress.mode === 'egzamin' && this.shift.examEligible && this.shift.totalChecked > 0) {
      const res = recordExamResult(
        this.progress,
        this.activePack.id,
        this.shift.score,
        accuracy,
        this.shift.dayNumber
      );
      this.shift.isNewDailyBest = res.isNewDailyBest;
    }

    saveProgress(this.progress);
    this.view = 'summary';
    this.render();
  }

  private openJsonModal(): void {
    this.stopTimer();
    this.jsonModalOpen = true;
    this.jsonStatus = null;
    this.resetConfirmArmed = false;
    this.render();
  }

  private closeJsonModal(): void {
    this.jsonModalOpen = false;
    this.resetConfirmArmed = false;
    if (
      this.view === 'shift' &&
      this.shift &&
      this.progress.mode === 'egzamin' &&
      !this.shift.evaluation &&
      !this.shift.timedOut
    ) {
      this.shift.deadlineMs = Date.now() + this.shift.remainingSec * 1000;
      this.startTimer();
    }
    this.render();
  }

  private formatTime(totalSec: number): string {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private render(): void {
    const codexVisible = this.codexOpen && !this.isCodexBlocked();
    this.root.innerHTML = `
      <div class="app-shell">
        ${this.renderTopBar()}
        <main class="main-area">
          ${this.view === 'hub' ? this.renderHub() : ''}
          ${this.view === 'shift' ? this.renderShiftWorkspace(codexVisible) : ''}
          ${this.view === 'summary' ? this.renderSummary() : ''}
        </main>
      </div>
      ${this.view !== 'shift' && codexVisible ? this.renderCodexDrawerStandalone() : ''}
      ${this.renderTokenPicker()}
      ${this.jsonModalOpen ? this.renderJsonModal() : ''}
    `;

    this.bindEvents();
  }

  private renderTopBar(): string {
    const inShift = this.view === 'shift' && this.shift !== null;
    const isEgzamin = this.progress.mode === 'egzamin';
    const codexBlocked = this.isCodexBlocked();

    return `
      <header class="topbar">
        <div class="topbar-brand">
          <span class="brand-seal">${ICONS.seal}</span>
          <div>
            <div class="brand-title">Do Poprawy</div>
            <div class="brand-sub">${this.escapeHtml(this.activePack.title)}</div>
          </div>
        </div>
        <div class="topbar-controls">
          ${
            this.view !== 'hub'
              ? `<button type="button" class="btn" id="btn-back-hub">${ICONS.back}<span>Дни</span></button>`
              : ''
          }
          <div class="mode-switch" role="group" aria-label="Режим игры">
            <button type="button" class="mode-btn ${!isEgzamin ? 'active' : ''}" data-mode="stazysta">Stażysta</button>
            <button type="button" class="mode-btn ${isEgzamin ? 'active' : ''}" data-mode="egzamin">Egzamin</button>
          </div>
          ${
            inShift && this.shift
              ? `
                ${
                  isEgzamin
                    ? `<div class="hud-pill ${this.shift.remainingSec <= 30 ? 'urgent' : ''}" id="hud-timer-pill">${ICONS.timer}<span id="hud-timer-value">${this.formatTime(this.shift.remainingSec)}</span></div>`
                    : ''
                }
                <div class="hud-pill" title="Очки за смену">${this.shift.score} pkt</div>
              `
              : ''
          }
          ${
            !codexBlocked
              ? `<button type="button" class="btn" id="btn-toggle-codex">${ICONS.codex}<span>Kodeks</span></button>`
              : ''
          }
          <button type="button" class="btn" id="btn-open-json">
            ${ICONS.json}
            <span>JSON</span>
          </button>
        </div>
      </header>
    `;
  }

  private renderHub(): string {
    const packProg = getPackProgress(this.progress, this.activePack.id);
    const vengefulCount = getPendingVengefulCount(this.progress, this.activePack.id);

    const dayCards = this.activePack.days
      .map((day) => {
        const stats = packProg.days[day.day];
        const statusHtml = stats?.completed
          ? `<span class="status-done">✓ Сдано · ${stats.bestAccuracy}% · ${stats.bestScore} pkt</span>`
          : `<span class="status-pending">Ожидает проверки</span>`;

        return `
          <article class="day-card">
            <div>
              <div class="day-card-head">
                <span>${this.escapeHtml(day.code)}</span>
                <span class="day-section-pill">${this.escapeHtml(day.section)}</span>
              </div>
              <h2 class="day-title">${this.escapeHtml(day.title)}</h2>
              <p class="day-subtitle">${this.escapeHtml(day.subtitle)}</p>
            </div>
            <div>
              <div class="day-stats">
                <span>${day.documents.length} бланков${day.day > 1 ? ' + 30% повтор' : ''}</span>
                ${statusHtml}
              </div>
              <button type="button" class="btn btn-primary" style="width: 100%; margin-top: 10px;" data-start-day="${day.day}">
                Начать смену
              </button>
            </div>
          </article>
        `;
      })
      .join('');

    return `
      <section class="hub-container">
        <div class="hub-banner">
          <div class="hub-banner-top">
            <div>
              <h1 class="hub-title">${this.escapeHtml(this.activePack.title)}</h1>
              <p class="hub-desc">${this.escapeHtml(this.activePack.description)}</p>
            </div>
            <div class="srs-badge ${vengefulCount === 0 ? 'clean' : ''}">
              ${ICONS.repeat}
              <span>${vengefulCount > 0 ? `Мстительные ошибки: ${vengefulCount}` : 'Все ошибки отработаны'}</span>
            </div>
          </div>
          <div class="mode-info-grid">
            <div class="mode-info-card">
              <strong>Stażysta (Стажёр)</strong>
              Без таймера. Свободный доступ к Кодексу правил в любой момент смены.
            </div>
            <div class="mode-info-card">
              <strong>Egzamin (Экзамен)</strong>
              Таймер на смену. Кодекс правил полностью отключён. Лучший результат за каждый календарный день попадает на график.
            </div>
          </div>
        </div>
        ${this.renderExamLeaderboard()}
        <div class="days-grid">
          ${dayCards}
        </div>
      </section>
    `;
  }

  private renderShiftWorkspace(codexVisible: boolean): string {
    if (!this.shift) {
      return '';
    }
    const item = this.shift.queue[this.shift.index];
    const doc = this.packIndex.docById.get(item.docId);
    if (!doc) {
      return '';
    }

    const packProg = getPackProgress(this.progress, this.activePack.id);
    const docProg = packProg.docs[doc.id];
    const isRepeat = item.isVengeful || item.isReview || Boolean(docProg?.needsReview);

    return `
      <div class="workspace-grid ${codexVisible ? 'codex-open' : ''}">
        <section class="desk-column">
          <div class="shift-meta-bar">
            <div class="shift-meta-left">
              <strong>День ${this.shift.dayNumber}</strong>
              <span>Бланк ${this.shift.index + 1} / ${this.shift.queue.length}</span>
              ${
                isRepeat
                  ? `<span class="review-chip">${ICONS.repeat}<span>${
                      docProg?.needsReview
                        ? `Повтор · ${docProg.consecutiveClean}/2 чисто`
                        : `Повтор § ${item.sourceDay}`
                    }</span></span>`
                  : ''
              }
            </div>
            <div class="shift-meta-right">
              <span>Серия: <strong>${this.shift.streak}</strong></span>
            </div>
          </div>

          ${this.renderDocumentCard(doc)}
          ${this.renderActionRow()}
          ${this.renderPrinterUpomnienie()}
        </section>

        ${codexVisible ? this.renderCodexPanel() : ''}
      </div>
    `;
  }

  private renderDocumentCard(doc: GameDocument): string {
    const evalRes = this.shift?.evaluation ?? null;
    const selections = this.shift?.selections ?? {};

    const paragraphsHtml = doc.paragraphs
      .map((para) => {
        const segs = para
          .map((seg) => {
            if (seg.type === 'text') {
              return this.escapeHtml(seg.text);
            }
            return this.renderToken(seg, selections[seg.id], evalRes);
          })
          .join('');
        return `<p class="doc-paragraph">${segs}</p>`;
      })
      .join('');

    let stampOverlay = '';
    if (evalRes && this.shift?.chosenStamp) {
      const label = this.shift.chosenStamp === 'zatwierdzono' ? 'ZATWIERDZONO' : 'DO POPRAWY';
      stampOverlay = `<div class="doc-stamp-overlay ${evalRes.passed ? 'pass' : 'fail'}">${label} · ${
        evalRes.passed ? 'ВЕРНО' : 'ОШИБКА'
      }</div>`;
    }

    return `
      <article class="paper-doc">
        <div class="doc-header">
          <div class="doc-header-top">
            <span class="doc-category">${this.escapeHtml(doc.category)}</span>
            <span>Nr: ${this.escapeHtml(doc.refNumber)}</span>
          </div>
          <h2 class="doc-title">${this.escapeHtml(doc.title)}</h2>
          <div class="doc-meta-grid">
            <span><strong>Od:</strong> ${this.escapeHtml(doc.sender)}</span>
            <span><strong>Data:</strong> ${this.escapeHtml(doc.date)}</span>
          </div>
        </div>
        <div class="doc-body">
          ${paragraphsHtml}
        </div>
        ${stampOverlay}
        ${
          !evalRes
            ? `<div class="doc-hint">Нажмите на выделенные фрагменты, чтобы исправить ошибки (или оставьте как есть, если бланк верный).</div>`
            : ''
        }
      </article>
    `;
  }

  private renderToken(
    token: TokenSegment,
    chosenRaw: string | undefined,
    evalRes: EvaluationResult | null
  ): string {
    const chosen = chosenRaw ?? token.shown;
    const isEdited = chosen !== token.shown;

    if (!evalRes) {
      const inner = isEdited
        ? `<del>${this.escapeHtml(token.shown)}</del><ins>${this.escapeHtml(chosen)}</ins>`
        : this.escapeHtml(token.shown);
      return `<button type="button" class="doc-token ${isEdited ? 'edited' : ''}" data-token-id="${this.escapeHtml(token.id)}">${inner}</button>`;
    }

    const isCorrect = chosen === token.correct;
    const cls = isCorrect ? 'result-ok' : 'result-err';
    const note = !isCorrect
      ? `<span class="token-correction-note">→ ${this.escapeHtml(token.correct)}</span>`
      : '';
    return `<button type="button" class="doc-token ${cls}" disabled>${this.escapeHtml(chosen)}${note}</button>`;
  }

  private renderActionRow(): string {
    if (!this.shift) {
      return '';
    }
    if (this.shift.evaluation) {
      const isLast = this.shift.index + 1 >= this.shift.queue.length;
      return `
        <button type="button" class="btn btn-primary next-btn" id="btn-next-doc">
          ${isLast ? 'Итоги смены →' : 'Следующий документ →'}
        </button>
      `;
    }

    return `
      <div class="stamp-bar">
        <button type="button" class="stamp-btn stamp-btn-approve" data-stamp="zatwierdzono">
          <span class="stamp-main">${ICONS.check}<span>ZATWIERDZONO</span></span>
          <span class="stamp-sub">Документ чистый (0 ошибок)</span>
        </button>
        <button type="button" class="stamp-btn stamp-btn-reject" data-stamp="do_poprawy">
          <span class="stamp-main">${ICONS.reject}<span>DO POPRAWY</span></span>
          <span class="stamp-sub">Есть ошибки — вернуть с правками</span>
        </button>
      </div>
    `;
  }

  private renderPrinterUpomnienie(): string {
    const evalRes = this.shift?.evaluation;
    if (!evalRes || evalRes.passed) {
      return '';
    }

    const slips: string[] = [];
    if (evalRes.stampError) {
      slips.push(`
        <div class="printer-slip">
          <p class="slip-text">${this.escapeHtml(evalRes.stampError)}</p>
        </div>
      `);
    }

    const codexBlocked = this.isCodexBlocked();
    for (const v of evalRes.violations) {
      slips.push(`
        <div class="printer-slip">
          <p class="slip-text">${this.escapeHtml(v.explanation)}</p>
          <div class="slip-meta">
            <span>Ваш выбор: <strong>${this.escapeHtml(v.chosen)}</strong> · Верно: <strong>${this.escapeHtml(v.correct)}</strong></span>
            ${
              codexBlocked
                ? `<span>§ ${this.escapeHtml(v.ruleId)}</span>`
                : `<button type="button" class="slip-rule-btn" data-open-rule="${this.escapeHtml(v.ruleId)}">Открыть § ${this.escapeHtml(v.ruleId)}</button>`
            }
          </div>
        </div>
      `);
    }

    return `
      <section class="printer-box" aria-live="polite">
        <div class="printer-head">
          ${ICONS.printer}
          <span>UPOMNIENIE · Выговор инспектора</span>
        </div>
        ${slips.join('')}
      </section>
    `;
  }

  private renderTokenPicker(): string {
    if (!this.shift || !this.shift.activeTokenId || this.shift.evaluation) {
      return '';
    }
    const item = this.shift.queue[this.shift.index];
    const doc = this.packIndex.docById.get(item.docId);
    if (!doc) {
      return '';
    }

    let targetToken: TokenSegment | null = null;
    for (const para of doc.paragraphs) {
      for (const seg of para) {
        if (seg.type === 'token' && seg.id === this.shift.activeTokenId) {
          targetToken = seg;
          break;
        }
      }
      if (targetToken) {
        break;
      }
    }
    if (!targetToken) {
      return '';
    }

    const currentChoice = this.shift.selections[targetToken.id] ?? targetToken.shown;
    const optionsHtml = targetToken.options
      .map((opt) => {
        const isSelected = opt === currentChoice;
        const isOrig = opt === targetToken!.shown;
        return `
          <button type="button" class="picker-option ${isSelected ? 'selected' : ''}" data-pick-opt="${this.escapeHtml(opt)}">
            <span>${this.escapeHtml(opt)}</span>
            ${isOrig ? '<span class="picker-orig-tag">в бланке</span>' : ''}
          </button>
        `;
      })
      .join('');

    return `
      <div class="picker-backdrop" id="picker-backdrop">
        <div class="picker-sheet" role="dialog" aria-modal="true" aria-label="Выбор исправления">
          <div class="picker-head">
            <span>Выберите форму</span>
            <button type="button" class="btn" style="min-height: 32px; padding: 2px 8px;" id="picker-close">${ICONS.close}</button>
          </div>
          <div class="picker-options">
            ${optionsHtml}
          </div>
        </div>
      </div>
    `;
  }

  private renderCodexDrawerStandalone(): string {
    return `
      <div class="codex-backdrop" id="codex-backdrop"></div>
      <div style="position: fixed; top: 0; right: 0; bottom: 0; width: min(92vw, 420px); z-index: 50; display: flex;">
        ${this.renderCodexPanel()}
      </div>
    `;
  }

  private renderCodexPanel(): string {
    const maxDay =
      this.codexShowAllDays || !this.shift
        ? Math.max(...this.activePack.days.map((d) => d.day))
        : this.shift.dayNumber;

    const unlockedDays = getUnlockedRules(this.activePack, maxDay);

    const filterPills = [
      `<button type="button" class="filter-pill ${this.codexSectionFilter === 'all' ? 'active' : ''}" data-codex-filter="all">Все</button>`,
      ...unlockedDays.map(
        (d) =>
          `<button type="button" class="filter-pill ${this.codexSectionFilter === d.day ? 'active' : ''}" data-codex-filter="${d.day}">${this.escapeHtml(d.section)}</button>`
      )
    ];

    if (this.shift && this.shift.dayNumber < this.activePack.days.length) {
      filterPills.push(
        `<button type="button" class="filter-pill ${this.codexShowAllDays ? 'active' : ''}" id="btn-codex-all-days">${
          this.codexShowAllDays ? 'Только открытые' : '+ Все §'
        }</button>`
      );
    }

    const visibleDays =
      this.codexSectionFilter === 'all'
        ? unlockedDays
        : unlockedDays.filter((d) => d.day === this.codexSectionFilter);

    const rulesHtml = visibleDays
      .flatMap((d) =>
        d.rules.map((r) => {
          const isHi = this.highlightedRuleId === r.id;
          const detailsHtml =
            r.details && r.details.length > 0
              ? `<ul class="rule-details">${r.details
                  .map((item) => `<li>${this.escapeHtml(item)}</li>`)
                  .join('')}</ul>`
              : '';
          return `
            <article class="rule-card ${isHi ? 'highlighted' : ''}" id="rule-${this.escapeHtml(r.id)}">
              <div class="rule-head">§ ${this.escapeHtml(r.id)} · ${this.escapeHtml(r.title)}</div>
              <div class="rule-formula">${this.escapeHtml(r.formula)}</div>
              ${detailsHtml}
              <div class="rule-pair">
                <span>❌ ${this.escapeHtml(r.wrong)}</span>
                <span>✅ ${this.escapeHtml(r.correct)}</span>
              </div>
              <div class="rule-trap">⚠️ Ловушка B2: ${this.escapeHtml(r.trap)}</div>
            </article>
          `;
        })
      )
      .join('');

    return `
      <div class="codex-backdrop" id="codex-backdrop"></div>
      <aside class="codex-panel" aria-label="Kodeks / Regulamin">
        <div class="codex-header">
          <div class="codex-title">${ICONS.codex}<span>Kodeks / Regulamin</span></div>
          <button type="button" class="codex-close-btn" id="codex-close-btn" aria-label="Закрыть Кодекс">${ICONS.close}</button>
        </div>
        <div class="codex-filters">
          ${filterPills.join('')}
        </div>
        <div class="codex-list">
          ${rulesHtml}
        </div>
      </aside>
    `;
  }

  private renderSummary(): string {
    if (!this.shift) {
      return '';
    }
    const accuracy =
      this.shift.totalChecked > 0
        ? Math.round((this.shift.cleanDocs / this.shift.totalChecked) * 100)
        : 0;
    const vengefulLeft = getPendingVengefulCount(this.progress, this.activePack.id);
    const hasNextDay = this.activePack.days.some((d) => d.day === this.shift!.dayNumber + 1);

    return `
      <section class="summary-card">
        <div class="doc-header" style="margin-bottom: 0;">
          <div class="doc-header-top">
            <span class="doc-category">Итоги смены · День ${this.shift.dayNumber}</span>
            <span>${this.shift.timedOut ? 'Время вышло' : 'Смена завершена'}</span>
          </div>
          <h1 class="doc-title" style="margin-bottom: 0;">Протокол работы инспектора</h1>
        </div>
        ${
          this.shift.isNewDailyBest
            ? `<div class="record-badge">★ Новый рекорд дня (Egzamin)!</div>`
            : ''
        }

        <div class="summary-stats">
          <div class="stat-box">
            <div class="stat-label">Очки</div>
            <div class="stat-value">${this.shift.score} pkt</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">Точность</div>
            <div class="stat-value">${accuracy}%</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">Выговоров</div>
            <div class="stat-value">${this.shift.upomnieniaCount}</div>
          </div>
          <div class="stat-box">
            <div class="stat-label">На повторе</div>
            <div class="stat-value">${vengefulLeft}</div>
          </div>
        </div>

        <div class="summary-actions">
          ${
            hasNextDay
              ? `<button type="button" class="btn btn-primary" data-start-day="${this.shift.dayNumber + 1}">Следующий день →</button>`
              : ''
          }
          <button type="button" class="btn" data-start-day="${this.shift.dayNumber}">Повторить смену</button>
          <button type="button" class="btn" id="btn-summary-hub">К списку дней</button>
        </div>
        ${this.renderExamLeaderboard(true)}
      </section>
    `;
  }

  private formatShortDate(isoDate: string): string {
    const parts = isoDate.split('-');
    return parts.length === 3 ? `${parts[2]}.${parts[1]}` : isoDate;
  }

  private formatFullDate(isoDate: string): string {
    const parts = isoDate.split('-');
    return parts.length === 3 ? `${parts[2]}.${parts[1]}.${parts[0]}` : isoDate;
  }

  private renderExamLeaderboard(compact = false): string {
    const records = getDailyExamRecords(this.progress, this.activePack.id);
    if (records.length === 0) {
      if (compact) {
        return '';
      }
      return `
        <section class="leaderboard-card">
          <div class="leaderboard-head">
            <span class="leaderboard-title">${ICONS.chart}<span>Рейтинг Egzamin · Лучший результат за день</span></span>
          </div>
          <p class="leaderboard-empty">Пройдите смену в режиме <strong>Egzamin</strong>, чтобы зафиксировать лучший результат дня на графике.</p>
        </section>
      `;
    }

    const chartRecords = records.slice(-14);
    const maxScore = Math.max(100, ...chartRecords.map((r) => r.bestScore));
    const overallBest = Math.max(...chartRecords.map((r) => r.bestScore));

    const svgW = 600;
    const svgH = 210;
    const padL = 44;
    const padR = 16;
    const padT = 24;
    const padB = 34;
    const plotW = svgW - padL - padR;
    const plotH = svgH - padT - padB;
    const slotW = plotW / chartRecords.length;
    const barW = Math.min(44, Math.max(16, slotW * 0.56));

    const gridLines = [0, 0.5, 1]
      .map((ratio) => {
        const y = Math.round(padT + plotH * (1 - ratio));
        const val = Math.round(maxScore * ratio);
        return `
          <line x1="${padL}" y1="${y}" x2="${svgW - padR}" y2="${y}" stroke="#c7bda3" stroke-width="1" stroke-dasharray="4 4" />
          <text x="${padL - 6}" y="${y + 4}" text-anchor="end" font-size="11" fill="#5b5749">${val}</text>
        `;
      })
      .join('');

    const points: string[] = [];
    const barsHtml = chartRecords
      .map((rec, idx) => {
        const cx = padL + slotW * (idx + 0.5);
        const h = Math.max(4, Math.round((rec.bestScore / maxScore) * plotH));
        const x = Math.round(cx - barW / 2);
        const y = Math.round(padT + plotH - h);
        const isTop = rec.bestScore === overallBest && overallBest > 0;
        const fill = isTop ? '#a52424' : '#245738';
        points.push(`${Math.round(cx)},${y}`);
        return `
          <rect x="${x}" y="${y}" width="${Math.round(barW)}" height="${h}" fill="${fill}" rx="2" />
          <text x="${Math.round(cx)}" y="${Math.max(13, y - 5)}" text-anchor="middle" font-size="11" font-weight="700" fill="#1c1d1a">${rec.bestScore}</text>
          <text x="${Math.round(cx)}" y="${svgH - 12}" text-anchor="middle" font-size="11" fill="#5b5749">${this.escapeHtml(this.formatShortDate(rec.date))}</text>
        `;
      })
      .join('');

    const trendLine =
      points.length >= 2
        ? `<polyline points="${points.join(' ')}" fill="none" stroke="#1c1d1a" stroke-width="1.5" stroke-opacity="0.45" />`
        : '';

    const ranked = [...records]
      .sort((a, b) => b.bestScore - a.bestScore || b.bestAccuracy - a.bestAccuracy)
      .slice(0, 7);

    const rowsHtml = ranked
      .map((rec, idx) => {
        return `
          <div class="leaderboard-row">
            <span class="leaderboard-rank">#${idx + 1}</span>
            <span class="leaderboard-date">${this.escapeHtml(this.formatFullDate(rec.date))}</span>
            <span class="leaderboard-meta">День ${rec.bestWorkDay} · ${rec.bestAccuracy}% · попыток: ${rec.attempts}</span>
            <strong class="leaderboard-score">${rec.bestScore} pkt</strong>
          </div>
        `;
      })
      .join('');

    return `
      <section class="leaderboard-card">
        <div class="leaderboard-head">
          <span class="leaderboard-title">${ICONS.chart}<span>Рейтинг Egzamin · Лучший результат за день</span></span>
          <span class="leaderboard-sub">Дней в зачёте: ${records.length}</span>
        </div>
        <div class="exam-chart-wrap">
          <svg class="exam-chart-svg" viewBox="0 0 ${svgW} ${svgH}" role="img" aria-label="График лучших результатов Egzamin по дням">
            ${gridLines}
            ${barsHtml}
            ${trendLine}
          </svg>
        </div>
        <div class="leaderboard-list">
          ${rowsHtml}
        </div>
      </section>
    `;
  }

  private renderJsonModal(): string {
    const packs = this.getAllPacks();
    const packItemsHtml = packs
      .map((p) => {
        const isBuiltIn = p.id === this.builtInPack.id;
        const isActive = p.id === this.activePack.id;
        return `
          <div class="pack-item">
            <div>
              <strong>${this.escapeHtml(p.title)}</strong> (${this.escapeHtml(p.level)})
              ${isActive ? ' · <em>активен</em>' : ''}
            </div>
            <div class="modal-row">
              ${
                !isActive
                  ? `<button type="button" class="btn" data-select-pack="${this.escapeHtml(p.id)}">Выбрать</button>`
                  : ''
              }
              ${
                !isBuiltIn
                  ? `<button type="button" class="btn btn-danger" data-delete-pack="${this.escapeHtml(p.id)}">Удалить</button>`
                  : ''
              }
            </div>
          </div>
        `;
      })
      .join('');

    return `
      <div class="modal-backdrop" id="json-modal-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true" aria-label="Импорт и экспорт JSON">
          <div class="modal-head">
            <h2>Импорт / Экспорт JSON</h2>
            <button type="button" class="btn" style="min-height: 34px; padding: 4px 8px;" id="btn-close-json">${ICONS.close}</button>
          </div>

          <div class="modal-tabs">
            <button type="button" class="filter-pill ${this.jsonModalTab === 'pack' ? 'active' : ''}" data-json-tab="pack">Паки заданий</button>
            <button type="button" class="filter-pill ${this.jsonModalTab === 'progress' ? 'active' : ''}" data-json-tab="progress">Прогресс</button>
          </div>

          ${
            this.jsonStatus
              ? `<div class="status-msg ${this.jsonStatus.ok ? 'ok' : 'err'}">${this.escapeHtml(this.jsonStatus.text)}</div>`
              : ''
          }

          ${
            this.jsonModalTab === 'pack'
              ? `
                <div class="pack-list">${packItemsHtml}</div>
                <div class="modal-row">
                  <label class="btn" for="pack-file-input">Загрузить файл .json</label>
                  <input id="pack-file-input" type="file" accept=".json,application/json" class="sr-only" />
                  <button type="button" class="btn" id="btn-export-pack">Скачать активный пак</button>
                </div>
                <textarea class="modal-textarea" id="pack-json-text" placeholder="Или вставьте JSON пака заданий сюда..."></textarea>
                <div class="modal-row">
                  <button type="button" class="btn btn-primary" id="btn-import-pack-text">Импортировать пак из текста</button>
                </div>
              `
              : `
                <div class="modal-row">
                  <button type="button" class="btn" id="btn-export-progress">Скачать прогресс (.json)</button>
                  <label class="btn" for="progress-file-input">Загрузить прогресс (.json)</label>
                  <input id="progress-file-input" type="file" accept=".json,application/json" class="sr-only" />
                </div>
                <textarea class="modal-textarea" id="progress-json-text" placeholder="Или вставьте JSON прогресса сюда..."></textarea>
                <div class="modal-row" style="justify-content: space-between;">
                  <button type="button" class="btn btn-primary" id="btn-import-progress-text">Импортировать прогресс</button>
                  <button type="button" class="btn btn-danger" id="btn-reset-progress">
                    ${this.resetConfirmArmed ? 'Точно сбросить? Нажмите ещё раз' : 'Сбросить прогресс'}
                  </button>
                </div>
              `
          }
        </div>
      </div>
    `;
  }

  private bindEvents(): void {
    document.getElementById('btn-back-hub')?.addEventListener('click', () => this.leaveShift());
    document.getElementById('btn-summary-hub')?.addEventListener('click', () => this.leaveShift());
    document.getElementById('btn-toggle-codex')?.addEventListener('click', () => this.toggleCodex());
    document.getElementById('codex-close-btn')?.addEventListener('click', () => {
      this.codexOpen = false;
      this.render();
    });
    document.getElementById('codex-backdrop')?.addEventListener('click', () => {
      this.codexOpen = false;
      this.render();
    });
    document.getElementById('btn-open-json')?.addEventListener('click', () => this.openJsonModal());
    document.getElementById('btn-close-json')?.addEventListener('click', () => this.closeJsonModal());
    document.getElementById('json-modal-backdrop')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) {
        this.closeJsonModal();
      }
    });

    document.querySelectorAll<HTMLElement>('[data-mode]').forEach((el) => {
      el.addEventListener('click', () => {
        const mode = el.dataset.mode as GameMode;
        this.setMode(mode);
      });
    });

    document.querySelectorAll<HTMLElement>('[data-start-day]').forEach((el) => {
      el.addEventListener('click', () => {
        const day = Number(el.dataset.startDay);
        if (Number.isInteger(day)) {
          this.startShift(day);
        }
      });
    });

    document.querySelectorAll<HTMLElement>('[data-token-id]').forEach((el) => {
      el.addEventListener('click', () => {
        if (!this.shift || this.shift.evaluation) {
          return;
        }
        this.shift.activeTokenId = el.dataset.tokenId ?? null;
        this.render();
      });
    });

    document.getElementById('picker-close')?.addEventListener('click', () => {
      if (this.shift) {
        this.shift.activeTokenId = null;
        this.render();
      }
    });
    document.getElementById('picker-backdrop')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget && this.shift) {
        this.shift.activeTokenId = null;
        this.render();
      }
    });

    document.querySelectorAll<HTMLElement>('[data-pick-opt]').forEach((el) => {
      el.addEventListener('click', () => {
        if (!this.shift || !this.shift.activeTokenId) {
          return;
        }
        const opt = el.dataset.pickOpt ?? '';
        this.shift.selections[this.shift.activeTokenId] = opt;
        this.shift.activeTokenId = null;
        this.render();
      });
    });

    document.querySelectorAll<HTMLElement>('[data-stamp]').forEach((el) => {
      el.addEventListener('click', () => {
        const stamp = el.dataset.stamp as StampAction;
        this.submitStamp(stamp);
      });
    });

    document.getElementById('btn-next-doc')?.addEventListener('click', () => this.nextDocument());

    document.querySelectorAll<HTMLElement>('[data-open-rule]').forEach((el) => {
      el.addEventListener('click', () => {
        const ruleId = el.dataset.openRule;
        if (ruleId) {
          this.openCodex(ruleId);
        }
      });
    });

    document.querySelectorAll<HTMLElement>('[data-codex-filter]').forEach((el) => {
      el.addEventListener('click', () => {
        const val = el.dataset.codexFilter;
        this.codexSectionFilter = val === 'all' ? 'all' : Number(val);
        this.highlightedRuleId = null;
        this.render();
      });
    });

    document.getElementById('btn-codex-all-days')?.addEventListener('click', () => {
      this.codexShowAllDays = !this.codexShowAllDays;
      this.render();
    });

    // JSON Modal Events
    document.querySelectorAll<HTMLElement>('[data-json-tab]').forEach((el) => {
      el.addEventListener('click', () => {
        this.jsonModalTab = el.dataset.jsonTab as ModalTab;
        this.jsonStatus = null;
        this.resetConfirmArmed = false;
        this.render();
      });
    });

    document.querySelectorAll<HTMLElement>('[data-select-pack]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.selectPack;
        if (!id) {
          return;
        }
        this.progress.activePackId = id;
        saveProgress(this.progress);
        this.activePack = this.resolveActivePack();
        this.packIndex = indexPack(this.activePack);
        this.shift = null;
        this.view = 'hub';
        this.jsonStatus = { ok: true, text: `Активирован пак: ${this.activePack.title}` };
        this.render();
      });
    });

    document.querySelectorAll<HTMLElement>('[data-delete-pack]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.deletePack;
        if (!id) {
          return;
        }
        this.customPacks = deleteCustomPack(id);
        if (this.progress.activePackId === id) {
          this.progress.activePackId = this.builtInPack.id;
          saveProgress(this.progress);
        }
        this.activePack = this.resolveActivePack();
        this.packIndex = indexPack(this.activePack);
        this.jsonStatus = { ok: true, text: 'Пользовательский пак удалён.' };
        this.render();
      });
    });

    document.getElementById('btn-export-pack')?.addEventListener('click', () => {
      downloadJson(`${this.activePack.id}.json`, this.activePack);
      this.jsonStatus = { ok: true, text: `Файл ${this.activePack.id}.json сохранён.` };
      this.render();
    });

    document.getElementById('pack-file-input')?.addEventListener('change', (e) => {
      const input = e.target as HTMLInputElement;
      const file = input.files?.[0];
      if (!file) {
        return;
      }
      file.text().then((txt) => this.handleImportPackText(txt));
    });

    document.getElementById('btn-import-pack-text')?.addEventListener('click', () => {
      const ta = document.getElementById('pack-json-text') as HTMLTextAreaElement | null;
      if (ta) {
        this.handleImportPackText(ta.value);
      }
    });

    document.getElementById('btn-export-progress')?.addEventListener('click', () => {
      downloadJson('do-poprawy-progress.json', this.progress);
      this.jsonStatus = { ok: true, text: 'Прогресс экспортирован в JSON.' };
      this.render();
    });

    document.getElementById('progress-file-input')?.addEventListener('change', (e) => {
      const input = e.target as HTMLInputElement;
      const file = input.files?.[0];
      if (!file) {
        return;
      }
      file.text().then((txt) => this.handleImportProgressText(txt));
    });

    document.getElementById('btn-import-progress-text')?.addEventListener('click', () => {
      const ta = document.getElementById('progress-json-text') as HTMLTextAreaElement | null;
      if (ta) {
        this.handleImportProgressText(ta.value);
      }
    });

    document.getElementById('btn-reset-progress')?.addEventListener('click', () => {
      if (!this.resetConfirmArmed) {
        this.resetConfirmArmed = true;
        this.render();
        return;
      }
      this.progress = resetProgress(this.activePack.id);
      this.resetConfirmArmed = false;
      this.shift = null;
      this.view = 'hub';
      this.jsonStatus = { ok: true, text: 'Прогресс полностью сброшен.' };
      this.render();
    });
  }

  private handleImportPackText(raw: string): void {
    try {
      const parsed: unknown = JSON.parse(raw);
      const res = validatePack(parsed);
      if (!res.ok) {
        this.jsonStatus = { ok: false, text: res.error };
        this.render();
        return;
      }
      if (res.pack.id === this.builtInPack.id) {
        this.jsonStatus = { ok: false, text: 'Нельзя перезаписать встроенный пак с тем же id.' };
        this.render();
        return;
      }
      this.customPacks = saveCustomPack(res.pack);
      this.progress.activePackId = res.pack.id;
      saveProgress(this.progress);
      this.activePack = this.resolveActivePack();
      this.packIndex = indexPack(this.activePack);
      this.shift = null;
      this.view = 'hub';
      this.jsonStatus = { ok: true, text: `Пак «${res.pack.title}» импортирован и активирован.` };
      this.render();
    } catch {
      this.jsonStatus = { ok: false, text: 'Ошибка чтения JSON. Проверьте синтаксис.' };
      this.render();
    }
  }

  private handleImportProgressText(raw: string): void {
    try {
      const parsed: unknown = JSON.parse(raw);
      const res = validateProgress(parsed);
      if (!res.ok) {
        this.jsonStatus = { ok: false, text: res.error };
        this.render();
        return;
      }
      this.progress = res.progress;
      saveProgress(this.progress);
      this.activePack = this.resolveActivePack();
      this.packIndex = indexPack(this.activePack);
      this.shift = null;
      this.view = 'hub';
      this.jsonStatus = { ok: true, text: 'Прогресс успешно импортирован.' };
      this.render();
    } catch {
      this.jsonStatus = { ok: false, text: 'Ошибка чтения JSON прогресса.' };
      this.render();
    }
  }
}
