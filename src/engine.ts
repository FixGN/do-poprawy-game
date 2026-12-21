import type {
  CodexRule,
  ContentPack,
  DailyExamRecord,
  DocProgress,
  EvaluationResult,
  GameDocument,
  PackProgress,
  ProgressState,
  ShiftQueueItem,
  StampAction,
  TokenSegment,
  Violation,
  WorkDay
} from './types';

export interface PackIndex {
  docById: Map<string, GameDocument>;
  dayByDocId: Map<string, number>;
  ruleById: Map<string, CodexRule>;
  dayByRuleId: Map<string, number>;
}

export function indexPack(pack: ContentPack): PackIndex {
  const docById = new Map<string, GameDocument>();
  const dayByDocId = new Map<string, number>();
  const ruleById = new Map<string, CodexRule>();
  const dayByRuleId = new Map<string, number>();

  for (const day of pack.days) {
    for (const rule of day.rules) {
      ruleById.set(rule.id, rule);
      dayByRuleId.set(rule.id, day.day);
    }
    for (const doc of day.documents) {
      docById.set(doc.id, doc);
      dayByDocId.set(doc.id, day.day);
    }
  }

  return { docById, dayByDocId, ruleById, dayByRuleId };
}

export function getUnlockedRules(pack: ContentPack, maxDay: number): WorkDay[] {
  return pack.days
    .filter((d) => d.day <= maxDay)
    .sort((a, b) => a.day - b.day);
}

export function getPackProgress(progress: ProgressState, packId: string): PackProgress {
  const existing = progress.packs[packId];
  if (existing) {
    return existing;
  }
  const empty: PackProgress = { docs: {}, days: {} };
  progress.packs[packId] = empty;
  return empty;
}

function shuffleInPlace<T>(items: T[], rng: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = items[i];
    items[i] = items[j];
    items[j] = tmp;
  }
  return items;
}

export function buildShiftQueue(
  pack: ContentPack,
  dayNumber: number,
  progress: ProgressState,
  rng: () => number = Math.random
): ShiftQueueItem[] {
  const targetDay = pack.days.find((d) => d.day === dayNumber);
  if (!targetDay) {
    return [];
  }

  const packProg = getPackProgress(progress, pack.id);
  const currentItems: ShiftQueueItem[] = targetDay.documents.map((doc) => {
    const docProg = packProg.docs[doc.id];
    return {
      docId: doc.id,
      sourceDay: dayNumber,
      isReview: false,
      isVengeful: Boolean(docProg?.needsReview)
    };
  });

  if (dayNumber <= 1 || currentItems.length === 0) {
    return shuffleInPlace([...currentItems], rng);
  }

  const prevPool: ShiftQueueItem[] = [];
  for (const day of pack.days) {
    if (day.day < dayNumber) {
      for (const doc of day.documents) {
        const docProg = packProg.docs[doc.id];
        prevPool.push({
          docId: doc.id,
          sourceDay: day.day,
          isReview: true,
          isVengeful: Boolean(docProg?.needsReview)
        });
      }
    }
  }

  const reviewCount = Math.min(
    prevPool.length,
    Math.max(2, Math.round(currentItems.length * 0.3))
  );

  // Prioritize vengeful (needsReview) docs, then least-recently-seen
  const sortedPrev = [...prevPool].sort((a, b) => {
    const progA = packProg.docs[a.docId];
    const progB = packProg.docs[b.docId];
    const needA = progA?.needsReview ? 1 : 0;
    const needB = progB?.needsReview ? 1 : 0;
    if (needA !== needB) {
      return needB - needA;
    }
    const seenA = progA?.lastSeenAt ?? 0;
    const seenB = progB?.lastSeenAt ?? 0;
    if (seenA !== seenB) {
      return seenA - seenB;
    }
    return a.docId.localeCompare(b.docId);
  });

  const selectedReviews = sortedPrev.slice(0, reviewCount);
  const shuffledCurrent = shuffleInPlace([...currentItems], rng);

  // Keep a current-day document first so the player immediately sees the new day's topic
  const firstItem = shuffledCurrent[0];
  const rest = shuffleInPlace([...shuffledCurrent.slice(1), ...selectedReviews], rng);

  return [firstItem, ...rest];
}

export function getDocumentTokens(doc: GameDocument): TokenSegment[] {
  const tokens: TokenSegment[] = [];
  for (const paragraph of doc.paragraphs) {
    for (const seg of paragraph) {
      if (seg.type === 'token') {
        tokens.push(seg);
      }
    }
  }
  return tokens;
}

export function evaluateDocument(
  doc: GameDocument,
  selections: Record<string, string>,
  stamp: StampAction
): EvaluationResult {
  const tokens = getDocumentTokens(doc);
  const violations: Violation[] = [];
  let hadErrors = false;

  for (const token of tokens) {
    const isErroneous = token.shown !== token.correct;
    if (isErroneous) {
      hadErrors = true;
    }
    const chosen = selections[token.id] ?? token.shown;

    if (isErroneous) {
      if (chosen === token.shown) {
        violations.push({
          tokenId: token.id,
          shown: token.shown,
          chosen,
          correct: token.correct,
          ruleId: token.ruleId,
          explanation: token.explanation,
          kind: 'missed_error'
        });
      } else if (chosen !== token.correct) {
        violations.push({
          tokenId: token.id,
          shown: token.shown,
          chosen,
          correct: token.correct,
          ruleId: token.ruleId,
          explanation: token.explanation,
          kind: 'wrong_fix'
        });
      }
    } else if (chosen !== token.correct) {
      violations.push({
        tokenId: token.id,
        shown: token.shown,
        chosen,
        correct: token.correct,
        ruleId: token.ruleId,
        explanation: token.explanation,
        kind: 'false_edit'
      });
    }
  }

  let stampError: string | null = null;
  if (!hadErrors && stamp === 'do_poprawy') {
    stampError = 'Документ составлен без ошибок — его нужно было утвердить печатью ZATWIERDZONO.';
  } else if (hadErrors && stamp === 'zatwierdzono') {
    stampError = 'В документе были ошибки — после указания исправлений бланк нужно отправить печатью DO POPRAWY.';
  } else if (hadErrors && violations.length > 0 && stamp === 'do_poprawy') {
    stampError = 'Чтобы отправить бланк DO POPRAWY, нужно отметить верные исправления всех ошибок.';
  }

  const passed = violations.length === 0 && stampError === null;

  return {
    passed,
    stampError,
    violations,
    hadErrors
  };
}

export function applyEvaluationToProgress(
  progress: ProgressState,
  packId: string,
  docId: string,
  passed: boolean,
  now: number = Date.now()
): DocProgress {
  const packProg = getPackProgress(progress, packId);
  const current: DocProgress = packProg.docs[docId] ?? {
    seen: 0,
    errors: 0,
    consecutiveClean: 0,
    needsReview: false,
    lastSeenAt: 0
  };

  current.seen += 1;
  current.lastSeenAt = now;

  if (!passed) {
    current.errors += 1;
    current.consecutiveClean = 0;
    current.needsReview = true;
  } else {
    current.consecutiveClean += 1;
    if (current.needsReview && current.consecutiveClean >= 2) {
      current.needsReview = false;
    }
  }

  packProg.docs[docId] = current;
  return current;
}

export function applyVengefulRequeue(
  queue: ShiftQueueItem[],
  currentIndex: number,
  item: ShiftQueueItem,
  docProgress: DocProgress,
  appearancesInShift: number
): boolean {
  if (!docProgress.needsReview || appearancesInShift >= 3) {
    return false;
  }

  const alreadyQueuedLater = queue
    .slice(currentIndex + 1)
    .some((q) => q.docId === item.docId);

  if (alreadyQueuedLater) {
    return false;
  }

  const insertAt = Math.min(queue.length, currentIndex + 3);
  queue.splice(insertAt, 0, {
    ...item,
    isVengeful: true
  });

  return true;
}

export function getPendingVengefulCount(progress: ProgressState, packId: string): number {
  const packProg = progress.packs[packId];
  if (!packProg) {
    return 0;
  }
  return Object.values(packProg.docs).filter((d) => d.needsReview).length;
}

export function computeShiftDurationSeconds(queueLength: number): number {
  return Math.max(180, queueLength * 30);
}

export function getLocalDateKey(now: number = Date.now()): string {
  const d = new Date(now);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function recordExamResult(
  progress: ProgressState,
  packId: string,
  score: number,
  accuracy: number,
  workDay: number,
  now: number = Date.now()
): { record: DailyExamRecord; isNewDailyBest: boolean } {
  const packProg = getPackProgress(progress, packId);
  if (!packProg.examDailyBest) {
    packProg.examDailyBest = {};
  }

  const dateKey = getLocalDateKey(now);
  const prev = packProg.examDailyBest[dateKey];

  if (!prev) {
    const created: DailyExamRecord = {
      date: dateKey,
      bestScore: score,
      bestAccuracy: accuracy,
      bestWorkDay: workDay,
      attempts: 1,
      achievedAt: now
    };
    packProg.examDailyBest[dateKey] = created;
    return { record: created, isNewDailyBest: true };
  }

  prev.attempts += 1;
  const isBetter =
    score > prev.bestScore || (score === prev.bestScore && accuracy > prev.bestAccuracy);

  if (isBetter) {
    prev.bestScore = score;
    prev.bestAccuracy = accuracy;
    prev.bestWorkDay = workDay;
    prev.achievedAt = now;
  }

  return { record: prev, isNewDailyBest: isBetter };
}

export function getDailyExamRecords(
  progress: ProgressState,
  packId: string
): DailyExamRecord[] {
  const examMap = progress.packs[packId]?.examDailyBest;
  if (!examMap) {
    return [];
  }
  return Object.values(examMap).sort((a, b) => a.date.localeCompare(b.date));
}
