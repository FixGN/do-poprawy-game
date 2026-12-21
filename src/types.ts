export type GameMode = 'stazysta' | 'egzamin';

export type StampAction = 'zatwierdzono' | 'do_poprawy';

export interface CodexRule {
  id: string;
  title: string;
  formula: string;
  details?: string[];
  wrong: string;
  correct: string;
  trap: string;
}

export interface TextSegment {
  type: 'text';
  text: string;
}

export interface TokenSegment {
  type: 'token';
  id: string;
  shown: string;
  correct: string;
  options: string[];
  ruleId: string;
  explanation: string;
}

export type DocSegment = TextSegment | TokenSegment;

export type DocCategory =
  | 'Wniosek'
  | 'Skarga'
  | 'Raport'
  | 'Ogłoszenie'
  | 'Pismo urzędowe'
  | 'Protokół';

export interface GameDocument {
  id: string;
  refNumber: string;
  category: DocCategory;
  title: string;
  sender: string;
  date: string;
  paragraphs: DocSegment[][];
}

export interface WorkDay {
  day: number;
  code: string;
  title: string;
  subtitle: string;
  section: string;
  rules: CodexRule[];
  documents: GameDocument[];
}

export interface ContentPack {
  schemaVersion: 1;
  id: string;
  title: string;
  level: string;
  description: string;
  days: WorkDay[];
}

export interface DocProgress {
  seen: number;
  errors: number;
  consecutiveClean: number;
  needsReview: boolean;
  lastSeenAt: number;
}

export interface DayStats {
  completed: boolean;
  bestScore: number;
  bestAccuracy: number;
  shiftsCompleted: number;
}

export interface DailyExamRecord {
  /** Local calendar date YYYY-MM-DD */
  date: string;
  bestScore: number;
  bestAccuracy: number;
  bestWorkDay: number;
  attempts: number;
  achievedAt: number;
}

export interface PackProgress {
  docs: Record<string, DocProgress>;
  days: Record<number, DayStats>;
  examDailyBest?: Record<string, DailyExamRecord>;
}

export interface ProgressState {
  schemaVersion: 1;
  mode: GameMode;
  activePackId: string;
  packs: Record<string, PackProgress>;
}

export interface Violation {
  tokenId: string;
  shown: string;
  chosen: string;
  correct: string;
  ruleId: string;
  explanation: string;
  kind: 'missed_error' | 'wrong_fix' | 'false_edit';
}

export interface EvaluationResult {
  passed: boolean;
  stampError: string | null;
  violations: Violation[];
  hadErrors: boolean;
}

export interface ShiftQueueItem {
  docId: string;
  sourceDay: number;
  isReview: boolean;
  isVengeful: boolean;
}
