import { LeftOutlined } from '@ant-design/icons';
import { ConfigProvider, Input, Modal, message } from 'antd';
import axios from 'axios';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';

import {
  getMyAssignment,
  getMyAssignmentReview,
  listMyAssignments,
  saveMyAnswer,
  submitMyAssignment,
} from '../api';
import ExamResultAnalysis from '../components/ExamResultAnalysis';
import type {
  AnswerItem,
  LearnerAssignmentDetail,
  LearnerAssignmentListItem,
  LearnerAssignmentReview,
  LearnerQuestion,
} from '../types';
import { formatDateTimeLocal } from '../utils/datetime';
import { splitStemBlanks, slotLabel } from '../utils/fillBlanks';
import { userAssignmentStatusLabel } from '../utils/labels';
import { isTaskReadingType } from '../utils/questionTypes';
import { zhongkaoProfile } from '../utils/zhongkaoTypes';

const FILTER_THEME = {
  token: {
    colorPrimary: '#7c5cfc',
    colorBorder: '#e4dcf4',
    colorPrimaryHover: '#6b4ef0',
    borderRadius: 12,
    controlHeight: 40,
  },
};

interface LearnerAssignmentsPageProps {
  entryAssignmentId?: number;
}

const TRAILING_ASK_RE = /^\s*\d{1,3}\s*[.、．]\s+(\S.*)$/;

function splitTrailingAsks(text: string): { body: string; asks: string[] } {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  const lines = normalized.split('\n');
  let end = lines.length;
  while (end > 0 && !lines[end - 1].trim()) end -= 1;
  let start = end;
  const asks: string[] = [];
  while (start > 0) {
    const matched = lines[start - 1].match(TRAILING_ASK_RE);
    if (!matched) break;
    asks.unshift(matched[1].trim());
    start -= 1;
  }
  const body = lines.slice(0, start).join('\n').trim();
  if (asks.length < 2 || !body) return { body: normalized, asks: [] };
  return { body, asks };
}

function prepareInlineParts(block: string): Array<{ type: 'text'; value: string } | { type: 'blank'; hint: string; lead: string }> {
  const parts: Array<{ type: 'text'; value: string } | { type: 'blank'; hint: string; lead: string }> = splitStemBlanks(block).map(
    (part) => (part.type === 'text' ? { type: 'text', value: part.value } : { type: 'blank', hint: '', lead: '' }),
  );
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (part.type !== 'blank') continue;
    const prev = parts[i - 1];
    if (prev?.type === 'text') {
      const kept = prev.value.match(/^([\s\S]*?)([^\s\n]+[ \t]*)$/);
      if (kept?.[2]) {
        prev.value = kept[1];
        part.lead = kept[2];
      }
    }
    const next = parts[i + 1];
    if (next?.type !== 'text') continue;
    const tail = splitBlankTail(next.value);
    part.hint = tail.hint;
    next.value = tail.rest;
  }
  return parts;
}

function passageBlocks(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .trim()
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);
}

const BLANK_MARK_RE = /_{3,}(?:\s*[（(](\d+)[）)])?/g;
const BLANK_TAIL_RE = /^\s*[（(]\s*\d+\s*[）)](?:\s*[（(]\s*([^）)]+?)\s*[）)])?/;

function splitBlankTail(text: string): { hint: string; rest: string } {
  const matched = text.match(BLANK_TAIL_RE);
  if (!matched) return { hint: '', rest: text };
  return { hint: (matched[1] || '').trim(), rest: text.slice(matched[0].length) };
}

function BlankMark({ n, value, children, wide }: { n: number; value?: string; children?: ReactNode; wide?: boolean }) {
  const shown = (value || '').trim();
  if (shown) {
    return (
      <span className="exam-slot is-filled">
        <b>{n}</b>
        <span className="exam-slot-value">{shown}</span>
      </span>
    );
  }
  return (
    <span className={`exam-slot${children ? ' is-input' : ''}${wide ? ' is-wide' : ''}`}>
      <b>{n}</b>
      {children}
    </span>
  );
}

function passageWithMarks(text: string, startAt: number, fills?: string[], wide?: boolean): { nodes: ReactNode[]; next: number } {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  let auto = startAt;
  for (const match of text.matchAll(BLANK_MARK_RE)) {
    const start = match.index ?? 0;
    const n = match[1] ? Number(match[1]) : auto;
    auto = Math.max(auto, n) + 1;
    const chunk = text.slice(last, start);
    const kept = chunk.match(/^([\s\S]*?)([^\s\n]+[ \t]*)$/);
    const value = (fills?.[n - 1] || '').trim();
    const mark = <BlankMark n={n} value={value} wide={wide} />;
    if (kept?.[2] && !value) {
      if (kept[1]) nodes.push(kept[1]);
      nodes.push(<span key={key} className="exam-keep">{kept[2]}{mark}</span>);
    } else {
      if (chunk) nodes.push(chunk);
      nodes.push(<span key={key}>{mark}</span>);
    }
    last = start + match[0].length;
    key += 1;
  }
  if (last < text.length) nodes.push(text.slice(last));
  if (!nodes.length) nodes.push(text);
  return { nodes, next: auto };
}

function ExamPassage({ text, fills, wideBlank }: { text: string; fills?: string[]; wideBlank?: boolean }) {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return null;
  let auto = 1;
  return (
    <div className="exam-read">
      {passageBlocks(normalized).map((block, index) => {
        const built = passageWithMarks(block, auto, fills, wideBlank);
        auto = built.next;
        return (
          <p key={index} className="exam-para">{built.nodes}</p>
        );
      })}
    </div>
  );
}

function splitLeadingBank(stem: string): { bank: string[]; passage: string } | null {
  const lines = stem.split('\n');
  const bank: string[] = [];
  let index = 0;
  while (index < lines.length && /^\s*[A-Z]\.\s+\S/.test(lines[index])) {
    bank.push(lines[index].trim());
    index += 1;
  }
  while (index < lines.length && !lines[index].trim()) index += 1;
  const passage = lines.slice(index).join('\n').trim();
  if (bank.length < 3 || !passage) return null;
  return { bank, passage };
}

interface DisplayOption {
  label: string;
  value: string;
  key: string;
}

const EXAM_FONT_SCALES = [0.9, 1, 1.15, 1.3, 1.45];
const EXAM_FONT_STORAGE_KEY = 'wq_exam_font_scale';
const COMPACT_EXAM_QUERY = '(max-width: 767px)';

function useCompactExam() {
  const [compact, setCompact] = useState(() => window.matchMedia(COMPACT_EXAM_QUERY).matches);
  useEffect(() => {
    const media = window.matchMedia(COMPACT_EXAM_QUERY);
    const onChange = () => setCompact(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return compact;
}

const COMPACT_FLOAT_ORIGIN = { x: 12, y: 64 };

function clampFloat(x: number, y: number, width: number, height: number) {
  const minY = 60;
  const maxX = Math.max(8, window.innerWidth - Math.min(width, window.innerWidth - 16) - 8);
  const maxY = Math.max(minY, window.innerHeight - Math.min(height, window.innerHeight - minY - 12) - 12);
  return {
    x: Math.min(maxX, Math.max(8, x)),
    y: Math.min(maxY, Math.max(minY, y)),
  };
}

function QuestionGridIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <rect x="3.5" y="3.5" width="6.4" height="6.4" rx="1.7" />
      <rect x="14.1" y="3.5" width="6.4" height="6.4" rx="1.7" />
      <rect x="3.5" y="14.1" width="6.4" height="6.4" rx="1.7" />
      <rect x="14.1" y="14.1" width="6.4" height="6.4" rx="1.7" />
    </svg>
  );
}

function ExamDock({
  compact,
  open,
  onOpenChange,
  stageRef,
  pauseCollapseRef,
  title,
  icon,
  children,
}: {
  compact: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  stageRef: RefObject<HTMLElement | null>;
  pauseCollapseRef: RefObject<boolean>;
  title: string;
  icon: ReactNode;
  children?: ReactNode;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const dragged = useRef(false);
  const [spot, setSpot] = useState(COMPACT_FLOAT_ORIGIN);

  useEffect(() => {
    if (!compact) return;
    const anchor = rootRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    setSpot((prev) => {
      const next = clampFloat(prev.x, prev.y, rect.width, rect.height);
      return next.x === prev.x && next.y === prev.y ? prev : next;
    });
  }, [compact, open]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!compact || event.button !== 0) return;
    const target = event.target;
    if (!(target instanceof Element) || !target.closest('.exam-float-toggle, .exam-float-title')) return;
    const anchor = rootRef.current;
    if (!anchor) return;
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = spot.x;
    const originY = spot.y;
    const pointerId = event.pointerId;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (Math.hypot(dx, dy) <= 5) return;
      dragged.current = true;
      const rect = anchor.getBoundingClientRect();
      setSpot(clampFloat(originX + dx, originY + dy, rect.width, rect.height));
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.setTimeout(() => {
        dragged.current = false;
      }, 0);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  useEffect(() => {
    if (!compact || !open) return;
    const stage = stageRef.current;
    const root = rootRef.current;
    if (!stage) return;
    let startX = 0;
    let startY = 0;
    const inside = (target: EventTarget | null) => target instanceof Node && !!root?.contains(target);
    const close = () => {
      if (pauseCollapseRef.current) return;
      onOpenChange(false);
    };
    const onWheel = (event: WheelEvent) => {
      if (inside(event.target)) return;
      if (Math.abs(event.deltaY) < 2 && Math.abs(event.deltaX) < 2) return;
      close();
    };
    const onTouchStart = (event: TouchEvent) => {
      startX = event.touches[0]?.clientX ?? 0;
      startY = event.touches[0]?.clientY ?? 0;
    };
    const onTouchMove = (event: TouchEvent) => {
      if (inside(event.target)) return;
      const x = event.touches[0]?.clientX ?? startX;
      const y = event.touches[0]?.clientY ?? startY;
      if (Math.hypot(x - startX, y - startY) > 12) close();
    };
    stage.addEventListener('wheel', onWheel, { passive: true });
    stage.addEventListener('touchstart', onTouchStart, { passive: true });
    stage.addEventListener('touchmove', onTouchMove, { passive: true });
    return () => {
      stage.removeEventListener('wheel', onWheel);
      stage.removeEventListener('touchstart', onTouchStart);
      stage.removeEventListener('touchmove', onTouchMove);
    };
  }, [compact, open, onOpenChange, pauseCollapseRef, stageRef]);

  return (
    <div
      ref={rootRef}
      className={compact ? 'exam-float-anchor' : 'exam-dock'}
      style={compact ? { left: spot.x, top: spot.y } : undefined}
      onPointerDown={onPointerDown}
    >
      {compact ? (
        <button
          type="button"
          className={`exam-float-toggle is-icon${open ? ' is-open' : ''}`}
          aria-expanded={open}
          aria-label={open ? `收起${title}` : `展开${title}`}
          onClick={() => {
            if (dragged.current) return;
            onOpenChange(!open);
          }}
        >
          {icon}
        </button>
      ) : null}
      {!compact || open ? <div className="exam-float">{children}</div> : null}
    </div>
  );
}

type ExamPhase = 'start' | 'exam' | 'result';
type DraftValue = string | string[];

function getApiErrorMessage(error: unknown): string | null {
  if (axios.isAxiosError(error)) {
    const detail = error.response?.data?.detail;
    if (typeof detail === 'string' && detail.trim()) {
      return detail;
    }
  }
  return null;
}

function getOptionValue(optionText: string): string {
  const text = optionText.trim();
  const matched = text.match(/^[A-Za-z0-9]{1,3}[\.\):、\s]+(.+)$/);
  return matched ? matched[1].trim() : text;
}

const COMPACT_CHOICE_MAX_CHARS = 22;
const COMPACT_CHOICE_MAX_WORDS = 3;

function isCompactChoiceGroup(labels: string[]): boolean {
  return labels.length > 0 && labels.every((label) => {
    const text = label.trim();
    if (!text) return false;
    const words = text.split(/\s+/).length;
    return text.length <= COMPACT_CHOICE_MAX_CHARS && words <= COMPACT_CHOICE_MAX_WORDS;
  });
}

function makeShuffledOptions(options: string[]): DisplayOption[] {
  const raw = options.map((option) => getOptionValue(option));
  for (let i = raw.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [raw[i], raw[j]] = [raw[j], raw[i]];
  }
  return raw.map((value, index) => ({
    value,
    key: String.fromCharCode(65 + index),
    label: value,
  }));
}

function isFlatChoiceOptions(options: unknown[]): options is string[] {
  return (
    Array.isArray(options) &&
    options.length > 0 &&
    options.every((item) => typeof item === 'string')
  );
}

function isGroupedChoiceOptions(options: unknown[]): options is string[][] {
  return (
    Array.isArray(options) &&
    options.length > 0 &&
    options.every(
      (group) =>
        Array.isArray(group) &&
        group.length > 0 &&
        group.every((item) => typeof item === 'string'),
    )
  );
}

function formatDue(value?: string | null): string | null {
  if (!value) return null;
  const text = formatDateTimeLocal(value);
  return text === '--' ? null : text.replace(/:\d{2}$/, '');
}

function buildAnswerPayloadForQuestion(
  q: LearnerQuestion | undefined,
  draft: DraftValue | undefined,
): { payload: AnswerItem[] | null; error?: string } {
  if (!q) return { payload: null };
  let payload: AnswerItem[];
  if (q.fill_slots && q.fill_slots.length > 0) {
    const draftArr = Array.isArray(draft)
      ? draft
      : typeof draft === 'string'
        ? [draft, ...Array.from({ length: Math.max(q.fill_slots.length - 1, 0) }, () => '')]
        : Array.from({ length: q.fill_slots.length }, () => '');
    payload = q.fill_slots.map((needFill, i) => {
      if (!needFill) return null;
      const v = (draftArr[i] || '').trim();
      return v ? v : null;
    });
  } else if (q.multiple || isGroupedChoiceOptions(q.options)) {
    const arr = Array.isArray(draft) ? draft : [];
    payload = arr.map((v) => {
      const t = (v || '').trim();
      return t ? t : null;
    });
  } else {
    const raw = typeof draft === 'string' ? draft.trim() : '';
    payload = raw ? [raw] : [];
  }
  if (payload.length === 0 || payload.every((item) => item === null)) {
    return { payload: null };
  }
  return { payload };
}

function clearedAnswerPayload(q: LearnerQuestion): AnswerItem[] {
  if (q.fill_slots?.length) return q.fill_slots.map(() => null);
  if (isGroupedChoiceOptions(q.options)) return q.options.map(() => null);
  return [null];
}

function draftFromSaved(q: LearnerQuestion): DraftValue | undefined {
  const saved = q.user_answer;
  if (!saved?.length) return undefined;
  if (isGroupedChoiceOptions(q.options)) {
    return q.options.map((_, idx) => {
      const item = saved[idx];
      return typeof item === 'string' ? item : '';
    });
  }
  if (q.fill_slots && q.fill_slots.length) {
    return q.fill_slots.map((_, idx) => {
      const item = saved[idx];
      return typeof item === 'string' ? item : '';
    });
  }
  if (q.multiple) {
    return saved.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
  }
  const first = saved.find((item) => typeof item === 'string' && item.trim() !== '');
  return typeof first === 'string' ? first : '';
}

function kindLabel(q: LearnerQuestion): string {
  if (q.question_type_name) return q.question_type_name;
  if (isGroupedChoiceOptions(q.options)) return '分组选择';
  if (isFlatChoiceOptions(q.options)) return q.multiple ? '多选题' : '选择题';
  if (q.fill_slots?.length) return '填空题';
  return '作答题';
}

export default function LearnerAssignmentsPage({
  entryAssignmentId,
}: LearnerAssignmentsPageProps) {
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<LearnerAssignmentListItem[]>([]);
  const [current, setCurrent] = useState<LearnerAssignmentDetail | null>(null);
  const [answerMap, setAnswerMap] = useState<Record<number, DraftValue>>({});
  const [phase, setPhase] = useState<ExamPhase>('start');
  const [cursor, setCursor] = useState(0);
  const [fontStep, setFontStep] = useState(() => {
    const saved = Number(window.localStorage.getItem(EXAM_FONT_STORAGE_KEY));
    const index = EXAM_FONT_SCALES.indexOf(saved);
    return index >= 0 ? index : 1;
  });
  const compactExam = useCompactExam();
  const [toolsOpen, setToolsOpen] = useState(true);
  const pauseDockCollapse = useRef(false);
  const [opening, setOpening] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedTick, setSavedTick] = useState(0);
  const [review, setReview] = useState<LearnerAssignmentReview | null>(null);

  const answerMapRef = useRef(answerMap);
  const currentRef = useRef(current);
  const saveTimers = useRef<Record<number, number>>({});
  const stageRef = useRef<HTMLElement>(null);
  answerMapRef.current = answerMap;
  currentRef.current = current;

  useEffect(() => {
    window.localStorage.setItem(EXAM_FONT_STORAGE_KEY, String(EXAM_FONT_SCALES[fontStep]));
  }, [fontStep]);

  useEffect(() => {
    if (!compactExam) return;
    pauseDockCollapse.current = true;
    setToolsOpen(true);
    const timer = window.setTimeout(() => {
      pauseDockCollapse.current = false;
    }, 240);
    return () => window.clearTimeout(timer);
  }, [compactExam]);

  useEffect(() => {
    if (phase !== 'exam') return;
    pauseDockCollapse.current = true;
    stageRef.current?.scrollTo(0, 0);
    const timer = window.setTimeout(() => {
      pauseDockCollapse.current = false;
    }, 160);
    return () => window.clearTimeout(timer);
  }, [cursor, phase]);

  async function loadList() {
    setLoading(true);
    try {
      const data = await listMyAssignments();
      setItems(data);
    } catch {
      message.error('加载我的任务失败');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadList();
  }, []);

  const sortedQuestions = useMemo(() => {
    if (!current) return [];
    return [...current.questions].sort((a, b) => a.question_order - b.question_order);
  }, [current]);

  const shuffledOptionMap = useMemo(() => {
    const flat: Record<number, DisplayOption[]> = {};
    const grouped: Record<number, DisplayOption[][]> = {};
    for (const q of sortedQuestions) {
      const profile = zhongkaoProfile(q.question_type_name);
      if (profile?.answerMode === "shared") {
        const bank = isFlatChoiceOptions(q.options)
          ? q.options
          : isGroupedChoiceOptions(q.options)
            ? q.options.flat()
            : [];
        flat[q.wrong_question_id] = makeShuffledOptions(bank);
      } else if (profile?.answerMode === "blank") {
        const parsed = splitLeadingBank(q.stem);
        if (parsed) flat[q.wrong_question_id] = makeShuffledOptions(parsed.bank);
      } else if (isFlatChoiceOptions(q.options)) {
        flat[q.wrong_question_id] = makeShuffledOptions(q.options);
      } else if (isGroupedChoiceOptions(q.options)) {
        grouped[q.wrong_question_id] = q.options.map((group) => makeShuffledOptions(group));
      }
    }
    return { flat, grouped };
  }, [sortedQuestions]);

  function getFillDraft(wrongQuestionId: number, slotCount: number): string[] {
    const draft = answerMap[wrongQuestionId];
    if (typeof draft === 'string') {
      if (slotCount <= 1) return [draft];
      return [draft, ...Array.from({ length: slotCount - 1 }, () => '')];
    }
    if (Array.isArray(draft) && draft.length === slotCount) {
      return draft.map((s) => (typeof s === 'string' ? s : ''));
    }
    return Array.from({ length: slotCount }, () => '');
  }

  const persistAnswer = useCallback(async (wrongQuestionId: number) => {
    const assignment = currentRef.current;
    if (!assignment) return;
    const q = assignment.questions.find((item) => item.wrong_question_id === wrongQuestionId);
    const built = buildAnswerPayloadForQuestion(q, answerMapRef.current[wrongQuestionId]);
    if (built.error) return;
    const payload = built.payload ?? clearedAnswerPayload(q);
    setSaving(true);
    try {
      await saveMyAnswer(assignment.assignment_id, wrongQuestionId, payload);
      setSavedTick(Date.now());
    } catch {
      // 交卷时会再保存一次
    } finally {
      setSaving(false);
    }
  }, []);

  function scheduleSave(wrongQuestionId: number) {
    window.clearTimeout(saveTimers.current[wrongQuestionId]);
    saveTimers.current[wrongQuestionId] = window.setTimeout(() => {
      void persistAnswer(wrongQuestionId);
    }, 450);
  }

  function setDraft(wrongQuestionId: number, value: DraftValue, persist = true) {
    setAnswerMap((prev) => ({ ...prev, [wrongQuestionId]: value }));
    if (persist) scheduleSave(wrongQuestionId);
  }

  function isAnswered(q: LearnerQuestion): boolean {
    const draft = answerMap[q.wrong_question_id];
    if (q.fill_slots && q.fill_slots.length) {
      const arr = getFillDraft(q.wrong_question_id, q.fill_slots.length);
      return q.fill_slots.some((need, i) => need && (arr[i] || '').trim());
    }
    if (q.multiple || isGroupedChoiceOptions(q.options)) {
      return Array.isArray(draft) && draft.some((item) => (item || '').trim());
    }
    return typeof draft === 'string' && draft.trim().length > 0;
  }

  async function openAssignment(id: number, startExam = false) {
    setOpening(true);
    try {
      const detail = await getMyAssignment(id);
      const drafts: Record<number, DraftValue> = {};
      const ordered = [...detail.questions].sort((a, b) => a.question_order - b.question_order);
      ordered.forEach((q) => {
        const draft = draftFromSaved(q);
        if (draft !== undefined) drafts[q.wrong_question_id] = draft;
      });
      const unansweredIndex = ordered.findIndex((q) => {
        const draft = drafts[q.wrong_question_id];
        if (draft === undefined) return true;
        if (Array.isArray(draft)) return !draft.some((item) => item.trim());
        return !draft.trim();
      });
      setCurrent(detail);
      setAnswerMap(drafts);
      setReview(null);
      setCursor(unansweredIndex >= 0 ? unansweredIndex : 0);
      setPhase(startExam || detail.status === 'in_progress' ? 'exam' : 'start');
    } catch (error) {
      message.error(getApiErrorMessage(error) || '加载任务详情失败');
    } finally {
      setOpening(false);
    }
  }

  useEffect(() => {
    if (entryAssignmentId) {
      openAssignment(entryAssignmentId, true).catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryAssignmentId]);

  useEffect(() => {
    if (!current && !review) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [current, review]);

  useEffect(() => {
    return () => {
      Object.values(saveTimers.current).forEach((id) => window.clearTimeout(id));
    };
  }, []);

  function closeExam() {
    Object.values(saveTimers.current).forEach((id) => window.clearTimeout(id));
    setCurrent(null);
    setAnswerMap({});
    setReview(null);
    setPhase('start');
    setCursor(0);
    void loadList();
  }

  async function openReview(id: number) {
    setOpening(true);
    try {
      const data = await getMyAssignmentReview(id);
      setCurrent(null);
      setAnswerMap({});
      setReview(data);
      setPhase('result');
    } catch (error) {
      message.error(getApiErrorMessage(error) || '加载作答结果失败');
    } finally {
      setOpening(false);
    }
  }

  async function handleSubmit() {
    if (!current) return;
    const unanswered = sortedQuestions.filter((q) => !isAnswered(q)).length;
    const run = async () => {
      setSubmitting(true);
      try {
        Object.values(saveTimers.current).forEach((id) => window.clearTimeout(id));
        const pendingAnswers: Array<{ wrongQuestionId: number; payload: AnswerItem[] }> = [];
        for (const q of sortedQuestions) {
          const built = buildAnswerPayloadForQuestion(q, answerMapRef.current[q.wrong_question_id]);
          if (built.error) {
            message.warning(built.error);
            return;
          }
          const draft = answerMapRef.current[q.wrong_question_id];
          const payload = built.payload ?? (draft !== undefined ? clearedAnswerPayload(q) : null);
          if (payload) {
            pendingAnswers.push({
              wrongQuestionId: q.wrong_question_id,
              payload,
            });
          }
        }
        if (!pendingAnswers.length) {
          message.warning('请至少作答一题后再提交');
          return;
        }
        for (const item of pendingAnswers) {
          await saveMyAnswer(current.assignment_id, item.wrongQuestionId, item.payload);
        }
        await submitMyAssignment(current.assignment_id);
        Modal.destroyAll();
        message.success('已交卷');
        await loadList();
        try {
          setReview(await getMyAssignmentReview(current.assignment_id));
        } catch (error) {
          message.warning(getApiErrorMessage(error) || '交卷成功，解析可稍后从已完成任务打开');
        }
        setPhase('result');
      } catch (error) {
        const detail = getApiErrorMessage(error);
        message.error(detail || '提交失败，请先至少保存一题答案');
      } finally {
        setSubmitting(false);
      }
    };
    if (unanswered > 0) {
      Modal.confirm({
        title: '还有题目未作答',
        content: `还有 ${unanswered} 题空白，确定现在交卷吗？`,
        okText: '交卷',
        cancelText: '继续作答',
        zIndex: 1200,
        onOk: run,
      });
      return;
    }
    await run();
  }

  const active = sortedQuestions[cursor];
  const answeredCount = sortedQuestions.filter(isAnswered).length;
  const progress = sortedQuestions.length
    ? Math.round((answeredCount / sortedQuestions.length) * 100)
    : 0;
  const slotTotal = sortedQuestions.reduce((sum, q) => {
    if (q.fill_slots?.length) return sum + q.fill_slots.filter(Boolean).length;
    if (isGroupedChoiceOptions(q.options)) return sum + q.options.length;
    return sum + 1;
  }, 0);

  useEffect(() => {
    if (phase !== 'exam' || !active) return undefined;
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA'].includes(target.tagName)) return;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault();
        setCursor((prev) => Math.min(prev + 1, sortedQuestions.length - 1));
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault();
        setCursor((prev) => Math.max(prev - 1, 0));
      }
      if (
        !active ||
        !isFlatChoiceOptions(active.options) ||
        active.multiple ||
        zhongkaoProfile(active.question_type_name)?.answerMode === "shared"
      ) {
        return;
      }
      const options = shuffledOptionMap.flat[active.wrong_question_id] || [];
      const idxFromDigit = Number(event.key) - 1;
      const idxFromLetter = event.key.toUpperCase().charCodeAt(0) - 65;
      const idx = event.key >= '1' && event.key <= '9' ? idxFromDigit : idxFromLetter;
      if (idx >= 0 && idx < options.length) {
        event.preventDefault();
        const picked = options[idx].value;
        const current = answerMapRef.current[active.wrong_question_id];
        setDraft(active.wrong_question_id, current === picked ? '' : picked);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, active, sortedQuestions.length, shuffledOptionMap]);

  function renderChoices(
    q: LearnerQuestion,
    options: DisplayOption[],
    selected: string | undefined,
    onPick: (value: string) => void,
    multiple = false,
    compact = false,
  ) {
    return (
      <div className={`exam-choices${compact ? ' is-compact' : ''}`} role={multiple ? 'group' : 'radiogroup'}>
        {options.map((option) => {
          const checked = multiple
            ? Array.isArray(answerMap[q.wrong_question_id]) &&
              (answerMap[q.wrong_question_id] as string[]).includes(option.value)
            : selected === option.value;
          return (
            <button
              key={`${q.wrong_question_id}-${option.key}-${option.value}`}
              type="button"
              className={`exam-choice${checked ? ' is-selected' : ''}`}
              onClick={() => onPick(!multiple && checked ? '' : option.value)}
            >
              <span className="exam-choice-key">{option.key}</span>
              <span className="exam-choice-text">{option.label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  function renderSharedPicker(
    q: LearnerQuestion,
    passage: string,
    options: DisplayOption[],
    count: number,
    hint: string,
  ) {
    const draft = getFillDraft(q.wrong_question_id, count);
    const writeSlot = (slotIndex: number, value: string) => {
      const next = getFillDraft(q.wrong_question_id, count);
      next[slotIndex] = value;
      setDraft(q.wrong_question_id, next);
    };
    const readable = splitTrailingAsks(passage);
    return (
      <>
        <ExamPassage text={readable.body} fills={draft} />
        <section className="exam-answer">
      <div className="exam-fills">
        <p className="exam-hint">{hint}</p>
        <ol className="exam-bank">
          {options.map((option) => (
            <li key={`${q.wrong_question_id}-bank-${option.key}`}>
              <b>{option.key}</b>
              <span>{option.label}</span>
            </li>
          ))}
        </ol>
        <div className="exam-shared-slots">
          {Array.from({ length: count }, (_, slotIndex) => {
            const picked = options.find((option) => option.value === draft[slotIndex]);
            return (
              <div key={`${q.wrong_question_id}-shared-${slotIndex}`} className="exam-shared-slot">
                <span className="exam-blank-no">{slotIndex + 1}</span>
                <div>
                  <div className="exam-letters" role="radiogroup" aria-label={`第 ${slotIndex + 1} 空`}>
                    {options.map((option) => {
                      const checked = draft[slotIndex] === option.value;
                      const usedElsewhere = draft.some((value, index) => index !== slotIndex && value === option.value);
                      return (
                        <button
                          key={`${q.wrong_question_id}-${slotIndex}-${option.key}`}
                          type="button"
                          className={`exam-letter${checked ? ' is-selected' : ''}${usedElsewhere ? ' is-used' : ''}`}
                          aria-pressed={checked}
                          onClick={() => writeSlot(slotIndex, checked ? '' : option.value)}
                        >
                          {option.key}
                        </button>
                      );
                    })}
                  </div>
                  {picked ? <p className="exam-shared-picked">{picked.label}</p> : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>
        </section>
      </>
    );
  }

  function renderQuestion(q: LearnerQuestion) {
    const zhongkao = zhongkaoProfile(q.question_type_name);
    if (zhongkao?.answerMode === "shared") {
      const count = q.fill_slots?.length || 1;
      const options = shuffledOptionMap.flat[q.wrong_question_id] || [];
      return renderSharedPicker(q, q.stem, options, count, zhongkao.examHint);
    }
    if (zhongkao?.answerMode === "blank") {
      const options = shuffledOptionMap.flat[q.wrong_question_id];
      const parsed = splitLeadingBank(q.stem);
      const count = q.fill_slots?.length || 0;
      if (options?.length && parsed && count > 0) {
        return renderSharedPicker(q, parsed.passage, options, count, zhongkao.examHint);
      }
    }
    if (zhongkao && (zhongkao.answerMode === "short" || zhongkao.answerMode === "mixed" || zhongkao.answerMode === "writing")) {
      const count = q.fill_slots?.length || (zhongkao.trailingWriting ? 2 : 1);
      const draft = getFillDraft(q.wrong_question_id, count);
      const writeSlot = (slotIndex: number, value: string) => {
        const next = getFillDraft(q.wrong_question_id, count);
        next[slotIndex] = value;
        setDraft(q.wrong_question_id, next);
      };
      const readable = splitTrailingAsks(q.stem);
      return (
        <>
          <ExamPassage text={readable.body} fills={draft} wideBlank={zhongkao.answerMode === 'short'} />
          <section className="exam-answer">
        <div className="exam-fills">
          <p className="exam-hint">{zhongkao.examHint}</p>
          {Array.from({ length: count }, (_, slotIndex) => {
            const writing = zhongkao.answerMode === "writing" || (zhongkao.trailingWriting && slotIndex === count - 1);
            const ask = readable.asks[slotIndex];
            const label = ask || (writing
              ? (zhongkao.writingLabel || (zhongkao.answerMode === "writing" ? "写作" : "微写作"))
              : `第 ${slotIndex + 1} ${zhongkao.unitLabel}`);
            return (
              <label key={`${q.wrong_question_id}-zk-${slotIndex}`} className={`exam-fill${writing ? ' is-write' : ''}`}>
                <span>{label}</span>
                <Input.TextArea
                  rows={writing ? Math.max(zhongkao.slotRows, 5) : 2}
                  placeholder={zhongkao.examPlaceholder || "写下你的答案"}
                  value={draft[slotIndex] || ""}
                  onChange={(e) => writeSlot(slotIndex, e.target.value)}
                />
              </label>
            );
          })}
        </div>
          </section>
        </>
      );
    }
    if (isFlatChoiceOptions(q.options)) {
      const options = shuffledOptionMap.flat[q.wrong_question_id] || [];
      if (q.multiple) {
        const selected = Array.isArray(answerMap[q.wrong_question_id])
          ? (answerMap[q.wrong_question_id] as string[])
          : [];
        return (
          <>
            <ExamPassage text={q.stem} />
            <section className="exam-answer">
            <p className="exam-hint">本题可多选</p>
            {renderChoices(
              q,
              options,
              undefined,
              (value) => {
                const next = selected.includes(value)
                  ? selected.filter((item) => item !== value)
                  : [...selected, value];
                setDraft(q.wrong_question_id, next);
              },
              true,
            )}
            </section>
          </>
        );
      }
      const currentAnswer = answerMap[q.wrong_question_id];
      return (
        <>
          <ExamPassage text={q.stem} />
          <section className="exam-answer">
            {renderChoices(
              q,
              options,
              typeof currentAnswer === 'string' ? currentAnswer : undefined,
              (value) => setDraft(q.wrong_question_id, value),
            )}
          </section>
        </>
      );
    }
    if (isGroupedChoiceOptions(q.options)) {
      const groups = shuffledOptionMap.grouped[q.wrong_question_id] || [];
      const currentGroupAnswers = Array.isArray(answerMap[q.wrong_question_id])
        ? (answerMap[q.wrong_question_id] as string[])
        : [];
      const readable = splitTrailingAsks(q.stem);
      return (
        <>
          <ExamPassage text={readable.body} fills={currentGroupAnswers} />
          <section className="exam-answer">
            {zhongkao?.examHint ? <p className="exam-hint">{zhongkao.examHint}</p> : null}
            <div className="exam-subqs">
              {groups.map((group, idx) => {
                const compact = isCompactChoiceGroup(group.map((option) => option.label));
                return (
                  <div key={`${q.wrong_question_id}-${idx}`} className="exam-subq is-inline">
                    <div className="exam-blank-no">{idx + 1}</div>
                    <div className="exam-subq-body">
                      {readable.asks[idx] ? <p className="exam-ask">{readable.asks[idx]}</p> : null}
                      {renderChoices(
                        q,
                        group,
                        currentGroupAnswers[idx],
                        (value) => {
                          const next = [...currentGroupAnswers];
                          next[idx] = value;
                          setDraft(q.wrong_question_id, next);
                        },
                        false,
                        compact,
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </>
      );
    }
    if (q.slot_kinds?.length || (q.fill_slots?.length && isTaskReadingType(q.question_type_name))) {
      const kinds = q.slot_kinds?.length
        ? q.slot_kinds
        : (q.fill_slots || []).map(() => 'short');
      const draft = getFillDraft(q.wrong_question_id, kinds.length);
      const writeSlot = (slotIndex: number, value: string) => {
        const next = getFillDraft(q.wrong_question_id, kinds.length);
        next[slotIndex] = value;
        setDraft(q.wrong_question_id, next);
      };
      const writingCount = kinds.filter((kind) => kind === 'writing').length;
      const readable = splitTrailingAsks(q.stem);
      return (
        <>
          <ExamPassage text={readable.body} />
          <section className="exam-answer">
        <div className="exam-fills">
          <p className="exam-hint">
            Task 1 按问作答；Task 2 续写不必与范文一字不差，写满要求即可。共 {kinds.length} 小题
            {writingCount ? `，其中 ${writingCount} 题为续写` : ''}。
          </p>
          {kinds.map((kind, slotIndex) => {
            const writing = kind === 'writing';
            const label = readable.asks[slotIndex] || (writing ? `续写 · 第 ${slotIndex + 1} 题` : `第 ${slotIndex + 1} 题`);
            return (
              <label key={`${q.wrong_question_id}-task-${slotIndex}`} className={`exam-fill${writing ? ' is-write' : ''}`}>
                <span>{label}</span>
                {writing ? (
                  <Input.TextArea
                    rows={6}
                    placeholder="按要求续写，约 30–50 词"
                    value={draft[slotIndex] || ''}
                    onChange={(e) => writeSlot(slotIndex, e.target.value)}
                  />
                ) : (
                  <Input.TextArea
                    rows={2}
                    placeholder="根据短文作答"
                    value={draft[slotIndex] || ''}
                    onChange={(e) => writeSlot(slotIndex, e.target.value)}
                  />
                )}
              </label>
            );
          })}
        </div>
          </section>
        </>
      );
    }
    if (q.fill_slots && q.fill_slots.length) {
      const slots = q.fill_slots;
      const fillable = slots.map((need, idx) => (need ? idx : -1)).filter((idx) => idx >= 0);
      const bank = zhongkao?.answerMode === 'blank' ? splitLeadingBank(q.stem) : null;
      const source = bank?.passage ?? q.stem;
      const parts = splitStemBlanks(source);
      const hasMarkers = parts.some((part) => part.type === 'blank');
      const markerCount = parts.filter((part) => part.type === 'blank').length;
      const inlineCount = hasMarkers ? Math.min(markerCount, fillable.length) : 0;
      const extraSlots = fillable.slice(inlineCount);
      const draft = getFillDraft(q.wrong_question_id, slots.length);
      const writeSlot = (slotIndex: number, value: string) => {
        const next = getFillDraft(q.wrong_question_id, slots.length);
        next[slotIndex] = value;
        setDraft(q.wrong_question_id, next);
      };
      let markerCursor = 0;
      const blocks = passageBlocks(source);
      return (
        <>
          <p className="exam-hint">
            {zhongkao
              ? `${zhongkao.examHint}共 ${fillable.length} ${zhongkao.unitLabel}。`
              : `每个空单独填写，不会的可以留空。共 ${fillable.length} 个空。`}
          </p>
          {bank ? (
            <div className="exam-wordbank">
              {bank.bank.map((item) => (
                <span key={item}>{item}</span>
              ))}
            </div>
          ) : null}
          {hasMarkers ? (
            <div className="exam-read">
              {blocks.map((block, blockIndex) => (
                <p key={blockIndex} className="exam-para">
                  {prepareInlineParts(block).map((part, i) => {
                    if (part.type === 'text') {
                      return <span key={`t-${blockIndex}-${i}`}>{part.value}</span>;
                    }
                    const slotIndex = fillable[markerCursor++];
                    if (slotIndex == null) {
                      return <BlankMark key={`b-${blockIndex}-${i}`} n={i + 1} />;
                    }
                    const n = fillable.indexOf(slotIndex) + 1;
                    const field = (
                      <BlankMark n={n}>
                        <input
                          className="exam-slot-input"
                          value={draft[slotIndex] || ''}
                          placeholder={part.hint || '填写'}
                          onChange={(e) => writeSlot(slotIndex, e.target.value)}
                          aria-label={`第 ${n} 空`}
                          autoComplete="off"
                        />
                      </BlankMark>
                    );
                    return (
                      <span key={`b-${blockIndex}-${i}`} className={part.lead ? 'exam-keep' : undefined}>
                        {part.lead}{field}
                      </span>
                    );
                  })}
                </p>
              ))}
            </div>
          ) : (
            <ExamPassage text={source} />
          )}
          {extraSlots.length ? (
            <section className="exam-answer">
              <div className="exam-fills">
                {extraSlots.map((slotIndex) => (
                  <label key={`extra-${slotIndex}`} className="exam-fill">
                    <span>第 {fillable.indexOf(slotIndex) + 1} 空</span>
                    <Input
                      placeholder="写下答案"
                      value={draft[slotIndex] || ''}
                      onChange={(e) => writeSlot(slotIndex, e.target.value)}
                    />
                  </label>
                ))}
              </div>
            </section>
          ) : null}
        </>
      );
    }
    const openAnswer = answerMap[q.wrong_question_id];
    return (
      <>
        <ExamPassage text={q.stem} />
        <section className="exam-answer">
          <div className="exam-fills">
            <p className="exam-hint">写下这题的答案，不会可以留空。</p>
            <Input
              placeholder="写下答案"
              value={typeof openAnswer === 'string' ? openAnswer : ''}
              onChange={(e) => setDraft(q.wrong_question_id, e.target.value)}
            />
          </div>
        </section>
      </>
    );
  }

  const pending = items.filter((row) => row.status === 'assigned' || row.status === 'in_progress');
  const done = items.filter((row) => row.status === 'submitted' || row.status === 'graded');

  return (
    <ConfigProvider theme={FILTER_THEME}>
      <div className="exam-home">
        <div className="exam-home-head">
          <div>
            <div className="exam-home-kicker">练习</div>
            <h1>我的任务</h1>
            <p>老师布置的练习会显示在这里。点开后一题一题作答，中途退出也会保留进度。</p>
          </div>
          <div className="exam-home-stat">
            <strong>{pending.length}</strong>
            <span>待完成</span>
          </div>
        </div>

        {loading && !items.length ? (
          <div className="exam-empty">正在加载任务…</div>
        ) : !items.length ? (
          <div className="exam-empty">暂时还没有布置给你的任务。</div>
        ) : (
          <>
            {pending.length ? (
              <section className="exam-board">
                {pending.map((row) => (
                  <article key={row.assignment_id} className="exam-ticket">
                    <div className="exam-ticket-top">
                      <span className={`list-status is-${row.status}`}>
                        {userAssignmentStatusLabel(row.status)}
                      </span>
                      <span>{row.question_count} 题</span>
                    </div>
                    <h2>{row.title}</h2>
                    <p>
                      {formatDue(row.due_at) ? `截止 ${formatDue(row.due_at)}` : '不限截止时间'}
                    </p>
                    <button
                      type="button"
                      className="exam-ticket-go"
                      disabled={opening}
                      onClick={() => openAssignment(row.assignment_id, row.status === 'in_progress')}
                    >
                      {row.status === 'in_progress' ? '继续作答' : '开始作答'}
                    </button>
                  </article>
                ))}
              </section>
            ) : null}

            {done.length ? (
              <section className="exam-done">
                <div className="exam-done-label">已完成</div>
                {done.map((row) => (
                  <button
                    key={row.assignment_id}
                    type="button"
                    className="exam-done-row"
                    disabled={opening}
                    onClick={() => void openReview(row.assignment_id)}
                  >
                    <div>
                      <strong>{row.title}</strong>
                      <span>{userAssignmentStatusLabel(row.status)}</span>
                    </div>
                    <em>
                      {typeof row.score === 'number'
                        ? `${row.score} 分 · ${((row.accuracy_rate || 0) * 100).toFixed(0)}%`
                        : '已交卷'}
                    </em>
                  </button>
                ))}
              </section>
            ) : null}
          </>
        )}
      </div>

      {current || review ? (
        <div className="exam-overlay" role="dialog" aria-modal="true" aria-label={current?.title || review?.title}>
          {phase === 'exam' ? <div className="exam-progress-line" style={{ width: `${progress}%` }} /> : null}
          <header className="exam-topbar">
            <button type="button" className="exam-icon-btn" onClick={closeExam} aria-label={phase === 'result' ? '离开回顾' : '离开作答'}>
              <LeftOutlined />
              离开
            </button>
            <div className="exam-topbar-title">{current?.title || review?.title}</div>
            <div className="exam-topbar-meta">
              {phase === 'exam' ? (
                <span>{saving ? '正在保存' : savedTick ? '已保存' : '作答会自动保存'}</span>
              ) : phase === 'result' ? (
                <span>已交卷</span>
              ) : (
                <span>
                  {answeredCount}/{sortedQuestions.length}
                </span>
              )}
            </div>
          </header>

          {phase === 'start' && current ? (
            <div className="exam-hero">
              <div className="exam-hero-card">
                <div className="exam-kicker">即将开始</div>
                <h2>{current.title}</h2>
                {current.description ? <p className="exam-hero-desc">{current.description}</p> : null}
                <ul className="exam-hero-meta">
                  <li>{sortedQuestions.length} 道题{slotTotal > sortedQuestions.length ? ` · ${slotTotal} 个空` : ''}</li>
                  <li>{slotTotal > sortedQuestions.length ? '按空计分，对几个空得几分' : '做对一题得相应分数'}</li>
                  <li>中途可退出，进度会保留</li>
                  {formatDue(current.due_at) ? <li>截止 {formatDue(current.due_at)}</li> : null}
                </ul>
                <button type="button" className="exam-primary" onClick={() => setPhase('exam')}>
                  开始作答
                </button>
              </div>
            </div>
          ) : null}

          {phase === 'exam' && active ? (
            <div className="exam-body">
              <ExamDock
                title="题目"
                icon={<QuestionGridIcon />}
                compact={compactExam}
                open={toolsOpen}
                onOpenChange={setToolsOpen}
                stageRef={stageRef}
                pauseCollapseRef={pauseDockCollapse}
              >
                <section className="exam-float-section">
                  <div className="exam-float-title">字号</div>
                  <div className="exam-font-size">
                    <button
                      type="button"
                      aria-label="缩小字号"
                      disabled={fontStep <= 0}
                      onClick={() => setFontStep((step) => Math.max(0, step - 1))}
                    >
                      A−
                    </button>
                    <button
                      type="button"
                      aria-label="放大字号"
                      disabled={fontStep >= EXAM_FONT_SCALES.length - 1}
                      onClick={() => setFontStep((step) => Math.min(EXAM_FONT_SCALES.length - 1, step + 1))}
                    >
                      A+
                    </button>
                  </div>
                </section>
                <section className="exam-float-section">
                  <div className="exam-float-title">
                    题号
                    <span>
                      {answeredCount} / {sortedQuestions.length}
                    </span>
                  </div>
                  <div className="exam-nav-grid">
                    {sortedQuestions.map((q, idx) => (
                      <button
                        key={q.wrong_question_id}
                        type="button"
                        className={`exam-nav-dot${idx === cursor ? ' is-current' : ''}${isAnswered(q) ? ' is-done' : ''}`}
                        onClick={() => setCursor(idx)}
                      >
                        {idx + 1}
                      </button>
                    ))}
                  </div>
                </section>
              </ExamDock>
              <section className="exam-stage" ref={stageRef}>
                <div className="exam-paper" style={{ '--exam-scale': String(EXAM_FONT_SCALES[fontStep]) } as CSSProperties}>
                  <div className="exam-kicker">
                    第 {cursor + 1} 题 · {kindLabel(active)}
                  </div>
                  {renderQuestion(active)}
                </div>
              </section>
            </div>
          ) : null}

          {phase === 'result' && review ? (
            <div className="exam-result">
              <div className="exam-result-hero">
                <div className="exam-score">
                  <strong>{Math.round(review.score ?? 0)}</strong>
                  <span>分</span>
                </div>
                <div>
                  <div className="exam-kicker">{current ? '交卷结果' : '已完成'}</div>
                  <h2>{current ? '这次作答已经记下了' : '回顾这次作答'}</h2>
                  <p>
                    {typeof review.correct_slots === 'number' && typeof review.total_slots === 'number' && review.total_slots > 0
                      ? `${review.correct_slots} / ${review.total_slots} 空正确`
                      : `${review.correct_questions} / ${review.total_questions} 题正确`}
                    {typeof review.score === 'number' ? `，得分 ${review.score.toFixed(0)}` : ''}
                  </p>
                </div>
              </div>
              <div className="exam-result-list">
                {[...review.questions]
                  .sort((a, b) => a.question_order - b.question_order)
                  .map((q, idx) => {
                    const zhongkao = zhongkaoProfile(q.question_type_name);
                    const unanswered = q.user_answer == null;
                    const totalSlots = q.total_slots || q.fill_slots?.filter(Boolean).length || 1;
                    const correctSlots = q.correct_slots ?? 0;
                    const flags = q.slot_correct || [];
                    const partial = totalSlots > 1;
                    const state = unanswered ? '' : q.is_correct ? ' is-ok' : correctSlots > 0 ? ' is-mid' : ' is-bad';
                    return (
                      <article key={q.wrong_question_id} className={`exam-result-item${state}`}>
                        <div className="exam-result-flag">
                          {unanswered ? '未' : q.is_correct ? '对' : partial ? `${correctSlots}/${totalSlots}` : '错'}
                        </div>
                        <div className="exam-result-main">
                          <div className="exam-kicker">
                            第 {idx + 1} 题
                            {partial ? ` · ${correctSlots}/${totalSlots} ${zhongkao?.unitLabel || "空"}` : ''}
                          </div>
                          <p>{q.stem}</p>
                          {flags.length > 1 ? (
                            <div className={q.slot_kinds?.includes('writing') || zhongkao?.answerMode === 'short' ? 'exam-slot-stack' : 'exam-slot-list'}>
                              {flags.map((ok, slotIdx) => {
                                const sourceIdx =
                                  q.fill_slots?.length
                                    ? q.fill_slots
                                        .map((need, idx) => (need ? idx : -1))
                                        .filter((idx) => idx >= 0)[slotIdx] ?? slotIdx
                                    : slotIdx;
                                const writing = q.slot_kinds?.[sourceIdx] === 'writing';
                                const userText = slotLabel(q.user_answer?.[sourceIdx]);
                                const stdText = slotLabel(q.standard_answer?.[sourceIdx]);
                                if (writing) {
                                  return (
                                    <div key={slotIdx} className={`exam-write-review${ok ? ' is-ok' : ' is-bad'}`}>
                                      <strong>
                                        {zhongkao?.trailingWriting ? '微写作' : `续写 · 第 ${slotIdx + 1} 题`} · {ok ? '已写' : '未写'}
                                      </strong>
                                      <p>{userText}</p>
                                      {stdText !== '空' ? (
                                        <p className="exam-result-std">参考 {stdText}</p>
                                      ) : null}
                                    </div>
                                  );
                                }
                                return (
                                  <span key={slotIdx} className={`exam-slot-chip${ok ? ' is-ok' : ' is-bad'}`}>
                                    {slotIdx + 1}. {userText}
                                    <em>{stdText}</em>
                                  </span>
                                );
                              })}
                            </div>
                          ) : (
                            <p>
                              你的答案 {slotLabel(q.user_answer?.[0] ?? q.user_answer)}
                              {q.standard_answer ? (
                                <span className="exam-result-std">
                                  {' '}
                                  · 参考 {slotLabel(q.standard_answer[0] ?? q.standard_answer)}
                                </span>
                              ) : null}
                            </p>
                          )}
                          <ExamResultAnalysis
                            analysis={q.ai_analysis}
                            questionTypeName={q.question_type_name}
                            defaultOpen={!q.is_correct}
                          />
                        </div>
                      </article>
                    );
                  })}
              </div>
              <button type="button" className="exam-primary" onClick={closeExam}>
                返回任务列表
              </button>
            </div>
          ) : null}

          {phase === 'exam' ? (
            <footer className="exam-footer">
              <button
                type="button"
                className="exam-ghost"
                disabled={cursor <= 0}
                onClick={() => setCursor((prev) => Math.max(prev - 1, 0))}
              >
                上一题
              </button>
              <div className="exam-footer-actions">
                {cursor < sortedQuestions.length - 1 ? (
                  <button
                    type="button"
                    className="exam-primary"
                    onClick={() => setCursor((prev) => Math.min(prev + 1, sortedQuestions.length - 1))}
                  >
                    下一题
                  </button>
                ) : null}
                <button
                  type="button"
                  className={cursor < sortedQuestions.length - 1 ? 'exam-ghost' : 'exam-primary'}
                  disabled={submitting}
                  onClick={() => void handleSubmit()}
                >
                  {submitting ? '正在交卷…' : '交卷'}
                </button>
              </div>
            </footer>
          ) : null}
        </div>
      ) : null}
    </ConfigProvider>
  );
}
