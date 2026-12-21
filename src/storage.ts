import type { ContentPack, ProgressState, TokenSegment } from './types';

const PROGRESS_KEY = 'do_poprawy_progress_v1';
const CUSTOM_PACKS_KEY = 'do_poprawy_custom_packs_v1';

export function createDefaultProgress(activePackId = 'b2-pack-1'): ProgressState {
  return {
    schemaVersion: 1,
    mode: 'stazysta',
    activePackId,
    packs: {}
  };
}

export function loadProgress(): ProgressState {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    if (!raw) {
      return createDefaultProgress();
    }
    const parsed: unknown = JSON.parse(raw);
    const res = validateProgress(parsed);
    return res.ok ? res.progress : createDefaultProgress();
  } catch {
    return createDefaultProgress();
  }
}

export function saveProgress(progress: ProgressState): void {
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function resetProgress(activePackId = 'b2-pack-1'): ProgressState {
  const fresh = createDefaultProgress(activePackId);
  saveProgress(fresh);
  return fresh;
}

export function loadCustomPacks(): ContentPack[] {
  try {
    const raw = localStorage.getItem(CUSTOM_PACKS_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    const valid: ContentPack[] = [];
    for (const item of parsed) {
      const res = validatePack(item);
      if (res.ok) {
        valid.push(res.pack);
      }
    }
    return valid;
  } catch {
    return [];
  }
}

export function saveCustomPack(pack: ContentPack): ContentPack[] {
  const existing = loadCustomPacks().filter((p) => p.id !== pack.id);
  const updated = [...existing, pack];
  try {
    localStorage.setItem(CUSTOM_PACKS_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage quota errors
  }
  return updated;
}

export function deleteCustomPack(packId: string): ContentPack[] {
  const updated = loadCustomPacks().filter((p) => p.id !== packId);
  try {
    localStorage.setItem(CUSTOM_PACKS_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage quota errors
  }
  return updated;
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0;
}

export function validatePack(
  input: unknown
): { ok: true; pack: ContentPack } | { ok: false; error: string } {
  if (!isRecord(input)) {
    return { ok: false, error: 'Корневой элемент JSON должен быть объектом.' };
  }
  if (input.schemaVersion !== 1) {
    return { ok: false, error: 'Неподдерживаемая schemaVersion (ожидается 1).' };
  }
  if (!isNonEmptyString(input.id) || !isNonEmptyString(input.title) || !isNonEmptyString(input.level)) {
    return { ok: false, error: 'Поля id, title и level обязательны.' };
  }
  if (!Array.isArray(input.days) || input.days.length === 0) {
    return { ok: false, error: 'Массив days должен содержать хотя бы 1 рабочий день.' };
  }

  const seenDocIds = new Set<string>();
  const seenRuleIds = new Set<string>();
  const availableRuleIds = new Set<string>();

  for (const dayItem of input.days) {
    if (!isRecord(dayItem)) {
      return { ok: false, error: 'Каждый день в days должен быть объектом.' };
    }
    if (typeof dayItem.day !== 'number' || !Number.isInteger(dayItem.day) || dayItem.day < 1) {
      return { ok: false, error: 'Поле day должно быть целым числом >= 1.' };
    }
    if (
      !isNonEmptyString(dayItem.code) ||
      !isNonEmptyString(dayItem.title) ||
      !isNonEmptyString(dayItem.subtitle) ||
      !isNonEmptyString(dayItem.section)
    ) {
      return { ok: false, error: `День ${dayItem.day}: отсутствуют обязательные текстовые поля.` };
    }
    if (!Array.isArray(dayItem.rules) || dayItem.rules.length === 0) {
      return { ok: false, error: `День ${dayItem.day}: требуется хотя бы одно правило в rules.` };
    }

    for (const rule of dayItem.rules) {
      if (!isRecord(rule) || !isNonEmptyString(rule.id) || !isNonEmptyString(rule.title)) {
        return { ok: false, error: `День ${dayItem.day}: некорректное правило Кодекса.` };
      }
      if (
        !isNonEmptyString(rule.formula) ||
        !isNonEmptyString(rule.wrong) ||
        !isNonEmptyString(rule.correct) ||
        !isNonEmptyString(rule.trap)
      ) {
        return { ok: false, error: `Правило § ${rule.id}: заполнены не все поля.` };
      }
      if (rule.details !== undefined) {
        if (!Array.isArray(rule.details) || !rule.details.every((d) => isNonEmptyString(d))) {
          return {
            ok: false,
            error: `Правило § ${rule.id}: поле details должно быть массивом непустых строк.`
          };
        }
      }
      if (seenRuleIds.has(rule.id)) {
        return { ok: false, error: `Дублирующийся ID правила: ${rule.id}.` };
      }
      seenRuleIds.add(rule.id);
      availableRuleIds.add(rule.id);
    }

    if (!Array.isArray(dayItem.documents) || dayItem.documents.length === 0) {
      return { ok: false, error: `День ${dayItem.day}: требуется хотя бы один документ.` };
    }

    for (const doc of dayItem.documents) {
      if (!isRecord(doc) || !isNonEmptyString(doc.id) || !isNonEmptyString(doc.title)) {
        return { ok: false, error: `День ${dayItem.day}: некорректный документ.` };
      }
      if (seenDocIds.has(doc.id)) {
        return { ok: false, error: `Дублирующийся ID документа: ${doc.id}.` };
      }
      seenDocIds.add(doc.id);

      if (
        !isNonEmptyString(doc.refNumber) ||
        !isNonEmptyString(doc.category) ||
        !isNonEmptyString(doc.sender) ||
        !isNonEmptyString(doc.date)
      ) {
        return { ok: false, error: `Документ ${doc.id}: отсутствуют метаданные.` };
      }
      if (!Array.isArray(doc.paragraphs) || doc.paragraphs.length === 0) {
        return { ok: false, error: `Документ ${doc.id}: отсутствуют абзацы.` };
      }

      const tokenIds = new Set<string>();
      for (const paragraph of doc.paragraphs) {
        if (!Array.isArray(paragraph)) {
          return { ok: false, error: `Документ ${doc.id}: абзац должен быть массивом сегментов.` };
        }
        for (const seg of paragraph) {
          if (!isRecord(seg)) {
            return { ok: false, error: `Документ ${doc.id}: сегмент должен быть объектом.` };
          }
          if (seg.type === 'text') {
            if (typeof seg.text !== 'string') {
              return { ok: false, error: `Документ ${doc.id}: текстовый сегмент без text.` };
            }
          } else if (seg.type === 'token') {
            const t = seg as Partial<TokenSegment>;
            if (
              !isNonEmptyString(t.id) ||
              !isNonEmptyString(t.shown) ||
              !isNonEmptyString(t.correct) ||
              !isNonEmptyString(t.ruleId) ||
              !isNonEmptyString(t.explanation)
            ) {
              return { ok: false, error: `Документ ${doc.id}: неполные поля токена.` };
            }
            if (tokenIds.has(t.id)) {
              return { ok: false, error: `Документ ${doc.id}: дублирующийся token id ${t.id}.` };
            }
            tokenIds.add(t.id);
            if (!availableRuleIds.has(t.ruleId)) {
              return { ok: false, error: `Документ ${doc.id}, токен ${t.id}: неизвестное правило ${t.ruleId}.` };
            }
            if (!Array.isArray(t.options) || t.options.length < 2 || t.options.length > 5) {
              return { ok: false, error: `Документ ${doc.id}, токен ${t.id}: должно быть 2–5 вариантов ответа.` };
            }
            const uniqueOpts = new Set(t.options);
            if (uniqueOpts.size !== t.options.length) {
              return { ok: false, error: `Документ ${doc.id}, токен ${t.id}: варианты ответа повторяются.` };
            }
            if (!uniqueOpts.has(t.shown) || !uniqueOpts.has(t.correct)) {
              return {
                ok: false,
                error: `Документ ${doc.id}, токен ${t.id}: options должны содержать и shown, и correct.`
              };
            }
          } else {
            return { ok: false, error: `Документ ${doc.id}: неизвестный тип сегмента.` };
          }
        }
      }
    }
  }

  return { ok: true, pack: input as unknown as ContentPack };
}

export function validateProgress(
  input: unknown
): { ok: true; progress: ProgressState } | { ok: false; error: string } {
  if (!isRecord(input)) {
    return { ok: false, error: 'Файл прогресса должен быть JSON-объектом.' };
  }
  if (input.schemaVersion !== 1) {
    return { ok: false, error: 'Неподдерживаемая schemaVersion прогресса.' };
  }
  if (input.mode !== 'stazysta' && input.mode !== 'egzamin') {
    return { ok: false, error: 'Некорректное поле mode (stazysta | egzamin).' };
  }
  if (!isNonEmptyString(input.activePackId)) {
    return { ok: false, error: 'Отсутствует activePackId.' };
  }
  if (!isRecord(input.packs)) {
    return { ok: false, error: 'Поле packs должно быть объектом.' };
  }
  return { ok: true, progress: input as unknown as ProgressState };
}

export function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
