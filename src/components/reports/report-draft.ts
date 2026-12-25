import type { ItemStatus } from "@/lib/types";

/**
 * 작업일보 작성 화면의 자동 임시 보관(localStorage).
 * 저장 버튼을 누르기 전에 화면을 벗어나거나 연결이 끊겨도 입력한 내용을 되살릴 수 있게 한다.
 * 기기는 개인별로 쓰므로 키에는 사업장과 작업일보(또는 작업일)만 넣는다.
 */

const PREFIX = "report-draft:";
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const STATUSES: readonly ItemStatus[] = ["in_progress", "completed", "delayed", "on_hold"];

export interface DraftValues {
  work_date: string;
  start_time: string;
  end_time: string;
  break_minutes: string;
  notes: string;
  support_request: string;
  next_day_plan: string;
}

export interface DraftItem {
  id: string | null;
  process_id: string;
  task_id: string;
  content: string;
  result: string;
  quantity: string;
  unit: string;
  status: ItemStatus;
  task_progress: string;
  process_progress: string;
}

export interface ReportDraft {
  v: 1;
  savedAt: number;
  values: DraftValues;
  items: DraftItem[];
}

/** 저장된 작업일보는 id 로, 아직 저장 전인 새 작업일보는 화면을 연 작업일로 구분한다. */
/** 기기를 여러 사람이 함께 쓸 수 있으므로 사용자별로 구분한다 (다른 사람의 임시 내용이 보이지 않게). */
export function draftKey(userId: string, projectId: string, reportId: string | null, openedDate: string): string {
  const scope = `${PREFIX}${userId}:${projectId}`;
  return reportId ? `${scope}:r:${reportId}` : `${scope}:new:${openedDate}`;
}

const VALUE_KEYS: (keyof DraftValues)[] = [
  "work_date", "start_time", "end_time", "break_minutes", "notes", "support_request", "next_day_plan",
];
const ITEM_TEXT_KEYS = [
  "process_id", "task_id", "content", "result", "quantity", "unit", "task_progress", "process_progress",
] as const;

const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

/** 보관된 JSON 을 검증해 안전한 형태로 바꾼다. 형식이 다르면 null. */
export function parseDraft(raw: string | null): ReportDraft | null {
  if (!raw) return null;
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== "object") return null;
    const d = data as Record<string, unknown>;
    if (d.v !== 1 || typeof d.savedAt !== "number" || !Number.isFinite(d.savedAt)) return null;
    if (!d.values || typeof d.values !== "object" || !Array.isArray(d.items)) return null;
    const source = d.values as Record<string, unknown>;
    const values = Object.fromEntries(VALUE_KEYS.map((k) => [k, str(source[k])])) as unknown as DraftValues;
    const items: DraftItem[] = d.items.slice(0, 30).flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const i = entry as Record<string, unknown>;
      const texts = Object.fromEntries(ITEM_TEXT_KEYS.map((k) => [k, str(i[k])])) as Record<(typeof ITEM_TEXT_KEYS)[number], string>;
      const status = STATUSES.find((s) => s === i.status) ?? "in_progress";
      return [{ ...texts, id: typeof i.id === "string" && i.id ? i.id : null, status }];
    });
    return { v: 1, savedAt: d.savedAt, values, items };
  } catch {
    return null;
  }
}

/** 두 내용이 같은지 비교한다 (작업내역의 id 는 비교하지 않는다). */
export function sameContent(
  a: { values: DraftValues; items: DraftItem[] },
  b: { values: DraftValues; items: DraftItem[] },
): boolean {
  const normalize = (x: { values: DraftValues; items: DraftItem[] }) =>
    JSON.stringify({
      values: VALUE_KEYS.map((k) => x.values[k] ?? ""),
      items: x.items.map((i) => [...ITEM_TEXT_KEYS.map((k) => i[k] ?? ""), i.status]),
    });
  return normalize(a) === normalize(b);
}

// 사생활 보호 모드나 저장 공간 부족으로 localStorage 를 쓸 수 없어도 화면은 계속 동작해야 한다.
export function readDraft(key: string): ReportDraft | null {
  try {
    return parseDraft(window.localStorage.getItem(key));
  } catch {
    return null;
  }
}

export function writeDraft(key: string, draft: Omit<ReportDraft, "v" | "savedAt">): void {
  try {
    const value: ReportDraft = { v: 1, savedAt: Date.now(), values: draft.values, items: draft.items };
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 보관하지 못해도 입력은 화면에 남아 있다
  }
}

export function removeDraft(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // 무시
  }
}

/** 오래된 임시 보관 내용을 지운다. */
export function purgeOldDrafts(now: number = Date.now()): void {
  try {
    const storage = window.localStorage;
    const stale: string[] = [];
    for (let n = 0; n < storage.length; n++) {
      const key = storage.key(n);
      if (!key?.startsWith(PREFIX)) continue;
      const draft = parseDraft(storage.getItem(key));
      if (!draft || now - draft.savedAt > MAX_AGE_MS) stale.push(key);
    }
    stale.forEach((key) => storage.removeItem(key));
  } catch {
    // 무시
  }
}
