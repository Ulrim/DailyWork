"use client";

import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { saveReport, type SaveReportInput } from "@/app/(app)/reports/actions";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field, FormError, FormNotice, Input, Select, Textarea } from "@/components/ui/form";
import { ITEM_STATUS } from "@/lib/constants";
import { formatMinutes, workMinutes } from "@/lib/dates";
import type { FormOptions, PhotoView } from "@/lib/reports";
import type { ItemStatus } from "@/lib/types";
import { cn } from "@/lib/utils";
import { PhotoUploader } from "./photo-uploader";
import {
  draftKey, purgeOldDrafts, readDraft, removeDraft, sameContent, writeDraft, type DraftItem, type ReportDraft,
} from "./report-draft";

interface ItemState {
  key: string;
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

export interface ReportFormValues {
  id: string | null;
  work_date: string;
  start_time: string;
  end_time: string;
  break_minutes: number;
  notes: string;
  support_request: string;
  next_day_plan: string;
  items: Omit<ItemState, "key">[];
}

// 서버 렌더링과 브라우저에서 같은 키가 나오도록 초기 항목은 순번으로, 추가 항목은 난수로 키를 만든다
const newItem = (key: string = crypto.randomUUID()): ItemState => ({
  key, id: null, process_id: "", task_id: "", content: "", result: "", quantity: "", unit: "",
  status: "in_progress", task_progress: "", process_progress: "",
});
const isBlank = (i: ItemState) =>
  !i.content.trim() && !i.result.trim() && !i.quantity && !i.process_id && !i.task_id && !i.process_progress;

const savedAtFormat = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });
const formatSavedAt = (ms: number) => savedAtFormat.format(new Date(ms));

const NETWORK_ERROR =
  "네트워크 문제로 저장하지 못했습니다. 입력한 내용은 화면에 그대로 있습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.";
const LEAVE_CONFIRM =
  "저장하지 않은 내용이 있습니다. 이 화면을 벗어날까요?\n(입력한 내용은 이 기기에 임시 보관되어, 작업일보를 다시 열면 복원할 수 있습니다.)";

type PersistResult = { id: string; submitted: boolean } | { error: string };

const toDraftItems = (items: ItemState[]): DraftItem[] => items.filter((i) => !isBlank(i)).map(({ key: _key, ...item }) => item);

export function ReportForm({
  projectId,
  userId,
  initial,
  initialPhotos,
  options,
  today,
  revisionComment,
  openedAt,
  serverUpdatedAt,
}: {
  /** 화면을 열 때의 사업장. 저장할 때 서버가 현재 선택된 사업장과 같은지 확인한다. */
  projectId: string;
  /** 로컬 임시 내용을 사용자별로 구분하는 데 쓴다 */
  userId: string;
  initial: ReportFormValues;
  initialPhotos: PhotoView[];
  options: FormOptions;
  today: string;
  revisionComment?: string | null;
  /** 새 작업일보 화면을 연 시각(ISO). 저장 응답을 받지 못한 뒤의 재저장을 같은 작업일보로 잇는 데 쓴다. */
  openedAt?: string | null;
  /** 서버에 저장된 작업일보의 마지막 수정 시각(ISO) */
  serverUpdatedAt?: string | null;
}) {
  const router = useRouter();
  const [reportId, setReportId] = useState(initial.id);
  const [values, setValues] = useState({
    work_date: initial.work_date,
    start_time: initial.start_time,
    end_time: initial.end_time,
    break_minutes: String(initial.break_minutes),
    notes: initial.notes,
    support_request: initial.support_request,
    next_day_plan: initial.next_day_plan,
  });
  const [items, setItems] = useState<ItemState[]>(
    initial.items.length ? initial.items.map((i, index) => ({ ...i, key: i.id ?? `init-${index}` })) : [newItem("init-0")],
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // 저장하지 않은 변경이 있는지
  const [dirty, setDirty] = useState(false);
  // 이 기기에 남아 있던 임시 보관 내용 (복원/삭제를 고르기 전)
  const [found, setFound] = useState<{ key: string; draft: ReportDraft } | null>(null);

  // 최신 상태를 사진 업로드·저장(비동기)과 이벤트 처리기에서도 읽을 수 있게 보관한다
  const latest = useRef({ values, items });
  useEffect(() => {
    latest.current = { values, items };
  });
  // 저장된 작업일보 id. 늦게 반영되는 렌더링에 되돌려지지 않도록 저장 직후 바로 기록한다.
  const reportIdRef = useRef(initial.id);
  const revision = useRef(0); // 입력이 바뀔 때마다 증가한다
  const dirtyRef = useRef(false);
  const foundRef = useRef(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const initialRef = useRef(initial);

  const keyFor = useCallback(
    (id: string | null) => draftKey(userId, projectId, id, initialRef.current.work_date),
    [userId, projectId],
  );

  /** 지금 화면의 내용을 이 기기에 임시 보관한다. */
  const stash = useCallback(() => {
    // 남아 있던 임시 내용의 처리를 고르기 전에는 덮어쓰지 않는다
    if (!dirtyRef.current || foundRef.current) return;
    const current = latest.current;
    writeDraft(keyFor(reportIdRef.current), { values: current.values, items: toDraftItems(current.items) });
  }, [keyFor]);

  // 처음 열 때: 이 기기에 남아 있는 임시 내용을 찾는다 (서버 렌더링 결과와 어긋나지 않게 effect 에서 읽는다)
  useEffect(() => {
    purgeOldDrafts();
    const start = initialRef.current;
    const base = {
      values: { ...start, break_minutes: String(start.break_minutes) },
      items: start.items.filter((i) => !isBlank({ ...i, key: "" })),
    };
    // 저장 응답을 받지 못하고 화면을 떠난 경우에는 '새 작업일보' 키에 남아 있을 수 있다
    const keys = [...new Set([keyFor(start.id), keyFor(null)])];
    let hit: { key: string; draft: ReportDraft } | null = null;
    for (const key of keys) {
      const draft = readDraft(key);
      if (!draft) continue;
      if (!hit && !sameContent(draft, base)) hit = { key, draft };
      else removeDraft(key);
    }
    if (hit) {
      foundRef.current = true;
      // localStorage 는 브라우저에서만 읽을 수 있어, 하이드레이션 뒤에 한 번 읽어 안내를 띄운다
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFound(hit);
    }
  }, [keyFor]);

  // 입력이 멈추면 잠시 뒤 임시 보관한다
  useEffect(() => {
    if (!dirty || found) return;
    const timer = setTimeout(stash, 400);
    return () => clearTimeout(timer);
  }, [dirty, found, values, items, reportId, stash]);

  // 화면이 가려지거나 닫힐 때, 앱 안에서 다른 화면으로 이동할 때는 바로 보관한다
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") stash();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", stash);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", stash);
      stash();
    };
  }, [stash]);

  // 저장하지 않은 내용이 있으면 새로 고침·닫기·다른 화면 이동 전에 확인한다
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      if (anchor.origin !== window.location.origin) return;
      if (anchor.pathname === window.location.pathname && anchor.search === window.location.search) return;
      if (!window.confirm(LEAVE_CONFIRM)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty]);

  const touch = () => {
    revision.current += 1;
    dirtyRef.current = true;
    setDirty(true);
    setNotice(null);
  };
  const set = <K extends keyof typeof values>(key: K, value: string) => {
    touch();
    setValues((v) => ({ ...v, [key]: value }));
  };
  const changeItems = (update: (list: ItemState[]) => ItemState[]) => {
    touch();
    setItems(update);
  };
  const setItem = (key: string, patch: Partial<ItemState>) =>
    changeItems((list) => list.map((i) => (i.key === key ? { ...i, ...patch } : i)));

  const minutes = workMinutes(values.start_time, values.end_time, Number(values.break_minutes) || 0);

  function restoreDraft() {
    if (!found) return;
    const known = new Set(initialRef.current.items.map((i) => i.id).filter(Boolean));
    const restored: ItemState[] = found.draft.items.map((i) => ({
      ...i,
      key: crypto.randomUUID(),
      // 서버에 더 이상 없는 작업내역은 새 항목으로 저장되게 한다
      id: i.id && known.has(i.id) ? i.id : null,
    }));
    const nextItems = restored.length ? restored : [newItem()];
    const nextValues = { ...latest.current.values, ...found.draft.values };
    setValues(nextValues);
    setItems(nextItems);
    latest.current = { values: nextValues, items: nextItems };
    if (found.key !== keyFor(reportIdRef.current)) removeDraft(found.key);
    foundRef.current = false;
    setFound(null);
    setError(null);
    touch();
  }

  function discardDraft() {
    if (!found) return;
    removeDraft(found.key);
    foundRef.current = false;
    setFound(null);
  }

  /** 저장 요청은 한 번에 하나씩 순서대로 보낸다 (버튼과 사진 자동 저장이 겹쳐도 같은 작업일보를 쓰도록). */
  function enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = queue.current.then(job, job);
    queue.current = run.catch(() => undefined);
    return run;
  }

  async function doPersist(submit: boolean): Promise<PersistResult> {
    const current = latest.current;
    const sentId = reportIdRef.current;
    const sentRevision = revision.current;
    const filled = current.items.filter((i) => !isBlank(i));
    const fail = (message: string): PersistResult => {
      setError(message);
      setNotice(null);
      return { error: message };
    };
    let result: Awaited<ReturnType<typeof saveReport>>;
    try {
      const input: SaveReportInput = {
        ...current.values,
        break_minutes: current.values.break_minutes === "" ? 0 : Number(current.values.break_minutes),
        items: filled.map(({ key: _key, ...item }) => item),
      };
      result = await saveReport(projectId, sentId, input, submit, sentId ? null : (openedAt ?? null));
    } catch {
      // 연결 끊김·시간 초과·서버 오류: 입력한 내용은 그대로 두고 다시 시도할 수 있게 한다
      stash();
      return fail(NETWORK_ERROR);
    }
    if (!result || !result.ok) return fail(result?.error ?? NETWORK_ERROR);
    if (!result.data) return fail(NETWORK_ERROR);

    const { id, itemIds, submitted, warning } = result.data;
    // 저장된 작업내역의 id 를 반영해 다음 저장 때 같은 행을 수정하게 한다
    const savedId = new Map(filled.map((item, n) => [item.key, itemIds[n]]));
    const withIds = (list: ItemState[]) => list.map((i) => (savedId.has(i.key) ? { ...i, id: savedId.get(i.key) ?? i.id } : i));
    reportIdRef.current = id;
    latest.current = { ...latest.current, items: withIds(latest.current.items) };
    setReportId(id);
    setItems(withIds);
    // 주소는 바꾸지 않는다. 새로 고치면 /reports/new 가 저장된 작업일보의 수정 화면으로 이동시킨다.

    const oldKey = keyFor(sentId);
    if (revision.current === sentRevision) {
      // 저장하는 동안 더 고친 내용이 없으면 임시 보관을 지운다
      dirtyRef.current = false;
      setDirty(false);
      // 복원 여부를 아직 고르지 않은 임시 내용은 남겨 둔다
      if (!foundRef.current) {
        removeDraft(oldKey);
        removeDraft(keyFor(id));
      }
    } else if (oldKey !== keyFor(id) && !foundRef.current) {
      // 새 작업일보가 처음 저장되었다: 보관 위치를 작업일보 id 기준으로 옮긴다
      removeDraft(oldKey);
      stash();
    }
    if (warning) {
      setError(warning);
      setNotice(null);
    } else {
      setError(null);
    }
    return { id, submitted };
  }

  const persist = (submit: boolean) => enqueue(() => doPersist(submit));

  /** 사진을 올리기 전에 작업일보 id 를 확보한다. 저장 중이면 끝나기를 기다린다. */
  const ensureReportId = () =>
    enqueue(async (): Promise<{ id: string } | { error: string }> => {
      const id = reportIdRef.current;
      return id ? { id } : doPersist(false);
    });

  function onSave(submit: boolean) {
    if (submit && !confirm("제출하면 관리자 검토 전까지 수정할 수 없습니다. 제출할까요?")) return;
    startTransition(async () => {
      try {
        const result = await persist(submit);
        if ("error" in result) return;
        if (!submit) {
          if (!dirtyRef.current) setNotice("임시저장했습니다.");
          else setNotice("임시저장했습니다. 저장 중에 고친 내용은 다시 저장해 주세요.");
          return;
        }
        if (!result.submitted) return; // 저장만 되고 제출은 실패: 안내를 보여 주고 화면에 남는다
        // 제출이 끝났으므로 이 기기의 임시 내용은 더 이상 필요 없다
        dirtyRef.current = false;
        setDirty(false);
        removeDraft(keyFor(result.id));
        router.push(`/reports/${result.id}`);
        router.refresh();
      } catch {
        setError(NETWORK_ERROR);
        setNotice(null);
      }
    });
  }

  return (
    <form className="space-y-4 pb-24 md:pb-0" onSubmit={(e) => e.preventDefault()}>
      {found && (
        <div className="rounded-xl border border-brand-300 bg-brand-50 px-4 py-3 text-sm text-brand-900" data-testid="draft-banner">
          <p className="font-semibold">저장하지 않은 내용이 있습니다</p>
          <p className="mt-1">
            이 기기에서 {formatSavedAt(found.draft.savedAt)}에 작성하던 내용이 남아 있습니다. 복원하면 아래 입력란이 그 내용으로 바뀝니다.
            {serverUpdatedAt && Date.parse(serverUpdatedAt) > found.draft.savedAt &&
              " 단, 서버에 저장된 내용이 더 나중에 저장된 것이니 복원 후 내용을 확인해 주세요."}
          </p>
          <div className="mt-2.5 flex gap-2">
            <Button size="sm" onClick={restoreDraft}>복원</Button>
            <Button size="sm" variant="outline" onClick={discardDraft}>삭제</Button>
          </div>
        </div>
      )}

      {revisionComment && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <p className="font-semibold">관리자 보완 요청</p>
          <p className="mt-1 whitespace-pre-wrap">{revisionComment}</p>
        </div>
      )}

      <Card>
        <CardHeader title="작업 시간" />
        <CardBody className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Field label="작업일" htmlFor="work_date" required className="col-span-2 md:col-span-1">
            <Input id="work_date" type="date" max={today} value={values.work_date} onChange={(e) => set("work_date", e.target.value)} />
          </Field>
          <Field label="시작시간" htmlFor="start_time" required>
            <Input id="start_time" type="time" value={values.start_time} onChange={(e) => set("start_time", e.target.value)} />
          </Field>
          <Field label="종료시간" htmlFor="end_time" required>
            <Input id="end_time" type="time" value={values.end_time} onChange={(e) => set("end_time", e.target.value)} />
          </Field>
          <Field label="휴게시간(분)" htmlFor="break_minutes" required>
            <Input id="break_minutes" type="number" inputMode="numeric" min={0} max={600} step={10} value={values.break_minutes} onChange={(e) => set("break_minutes", e.target.value)} />
          </Field>
          <div className="col-span-2 flex items-center justify-between rounded-lg bg-brand-50 px-3 py-2.5 md:col-span-4">
            <span className="text-sm text-brand-800">실제 작업시간</span>
            <span data-testid="work-minutes" className={cn("text-base font-bold", minutes != null && minutes > 0 ? "text-brand-800" : "text-red-600")}>
              {minutes != null && minutes > 0 ? formatMinutes(minutes) : "시간을 확인해 주세요"}
            </span>
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="작업내역" description="공정별로 나누어 여러 건을 등록할 수 있습니다." />
        <CardBody className="space-y-4">
          {items.map((item, index) => {
            const tasks = options.tasks.filter((t) => !item.process_id || !t.process_id || t.process_id === item.process_id);
            return (
              <fieldset key={item.key} className="rounded-xl border border-gray-200 p-3 md:p-4" data-testid="report-item">
                <legend className="sr-only">작업내역 {index + 1}</legend>
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-sm font-semibold text-brand-800">작업내역 {index + 1}</span>
                  {items.length > 1 && (
                    <Button variant="ghost" size="sm" className="text-red-600" onClick={() => changeItems((list) => list.filter((i) => i.key !== item.key))}>
                      <Trash2 /> 삭제
                    </Button>
                  )}
                </div>
                <div className="grid gap-3 md:grid-cols-2">
                  <Field label="공정" htmlFor={`process-${item.key}`}>
                    <Select id={`process-${item.key}`} value={item.process_id} onChange={(e) => setItem(item.key, { process_id: e.target.value })}>
                      <option value="">선택 안 함</option>
                      {options.processes.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="배정 업무" htmlFor={`task-${item.key}`}>
                    <Select
                      id={`task-${item.key}`}
                      value={item.task_id}
                      onChange={(e) => {
                        const task = options.tasks.find((t) => t.id === e.target.value);
                        setItem(item.key, {
                          task_id: e.target.value,
                          process_id: task?.process_id ?? item.process_id,
                          task_progress: task ? String(task.progress) : "",
                        });
                      }}
                    >
                      <option value="">선택 안 함</option>
                      {tasks.map((t) => (
                        <option key={t.id} value={t.id}>{t.title}</option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="작업내용" htmlFor={`content-${item.key}`} required className="md:col-span-2">
                    <Textarea id={`content-${item.key}`} rows={2} maxLength={2000} placeholder="예) A동 기둥 세우기" value={item.content} onChange={(e) => setItem(item.key, { content: e.target.value })} />
                  </Field>
                  <Field label="작업실적" htmlFor={`result-${item.key}`} className="md:col-span-2">
                    <Textarea id={`result-${item.key}`} rows={2} maxLength={2000} placeholder="예) 기둥 8본 설치 완료" value={item.result} onChange={(e) => setItem(item.key, { result: e.target.value })} />
                  </Field>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="수량" htmlFor={`quantity-${item.key}`}>
                      <Input id={`quantity-${item.key}`} type="number" inputMode="decimal" min={0} step="any" value={item.quantity} onChange={(e) => setItem(item.key, { quantity: e.target.value })} />
                    </Field>
                    <Field label="단위" htmlFor={`unit-${item.key}`}>
                      <Input id={`unit-${item.key}`} maxLength={20} placeholder="m, 본, ㎡" value={item.unit} onChange={(e) => setItem(item.key, { unit: e.target.value })} />
                    </Field>
                  </div>
                  <div>
                    <span className="mb-1.5 block text-sm font-medium text-gray-700">진행상태</span>
                    <div className="grid grid-cols-4 gap-1.5" role="radiogroup" aria-label="진행상태">
                      {(Object.keys(ITEM_STATUS) as ItemStatus[]).map((status) => (
                        <button
                          key={status}
                          type="button"
                          role="radio"
                          aria-checked={item.status === status}
                          onClick={() => setItem(item.key, { status })}
                          className={cn(
                            "h-11 rounded-lg border text-sm font-semibold md:h-10",
                            item.status === status ? "border-brand-700 bg-brand-700 text-white" : "border-gray-300 bg-white text-gray-700",
                          )}
                        >
                          {ITEM_STATUS[status].label}
                        </button>
                      ))}
                    </div>
                  </div>
                  {item.task_id && (
                    <Field label="업무 진행률(%)" htmlFor={`task-progress-${item.key}`} hint="배정 업무의 누계 진행률">
                      <Input id={`task-progress-${item.key}`} type="number" inputMode="numeric" min={0} max={100} value={item.task_progress} onChange={(e) => setItem(item.key, { task_progress: e.target.value })} />
                    </Field>
                  )}
                  {item.process_id && (
                    <Field label="공정 누계 실적률(%)" htmlFor={`process-progress-${item.key}`} hint="선택 입력. 승인되면 공정률에 반영됩니다.">
                      <Input id={`process-progress-${item.key}`} type="number" inputMode="decimal" min={0} max={100} step="0.1" value={item.process_progress} onChange={(e) => setItem(item.key, { process_progress: e.target.value })} />
                    </Field>
                  )}
                </div>
              </fieldset>
            );
          })}
          <Button variant="outline" className="w-full" onClick={() => changeItems((list) => [...list, newItem()])}>
            <Plus /> 작업내역 추가
          </Button>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="현장 사진" />
        <CardBody>
          <PhotoUploader
            projectId={projectId}
            initial={initialPhotos}
            ensureReportId={ensureReportId}
          />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="특이사항 및 계획" />
        <CardBody className="space-y-3">
          <Field label="특이사항" htmlFor="notes">
            <Textarea id="notes" rows={2} maxLength={2000} placeholder="안전, 품질, 자재, 기상 등 특이사항" value={values.notes} onChange={(e) => set("notes", e.target.value)} />
          </Field>
          <Field label="지원 요청사항" htmlFor="support_request">
            <Textarea id="support_request" rows={2} maxLength={2000} placeholder="인력, 장비, 자재, 의사결정 등" value={values.support_request} onChange={(e) => set("support_request", e.target.value)} />
          </Field>
          <Field label="익일 작업계획" htmlFor="next_day_plan">
            <Textarea id="next_day_plan" rows={2} maxLength={2000} value={values.next_day_plan} onChange={(e) => set("next_day_plan", e.target.value)} />
          </Field>
        </CardBody>
      </Card>

      <div className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-20 border-t border-gray-200 bg-white/95 px-3 py-2.5 backdrop-blur md:static md:border-0 md:bg-transparent md:p-0">
        <div className="space-y-2">
          <FormError message={error} />
          {!error && <FormNotice message={notice} />}
          <div className="grid grid-cols-2 gap-2 md:flex md:justify-end">
            <Button variant="outline" size="lg" disabled={pending} onClick={() => onSave(false)}>
              임시저장
            </Button>
            <Button size="lg" disabled={pending} onClick={() => onSave(true)}>
              {pending ? "처리 중…" : "제출"}
            </Button>
          </div>
        </div>
      </div>
    </form>
  );
}
