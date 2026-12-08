import type { AnswerItem } from "../types";
import { countStemBlanks } from "./fillBlanks";

export type ZhongkaoAnswerMode = "blank" | "word" | "short";
export type ZhongkaoSlotKind = "blank" | "short";

export interface ZhongkaoSlotSpec {
  kind: ZhongkaoSlotKind;
  label: string;
  rows: number;
  placeholder: string;
}

export interface ZhongkaoTypeProfile {
  name: string;
  answerMode: ZhongkaoAnswerMode;
  stemRows: number;
  stemPlaceholder: string;
  entryHint: string;
  optionsExtra: string;
  answerExtra: string;
  allowAdd: boolean;
  addLabel: string;
  slotKind: ZhongkaoSlotKind;
  slotRows: number;
  slotPlaceholder: string;
  examHint: string;
  unitLabel: string;
}

export const ZHONGKAO_WORD_BANK = "新中考选词填空";
export const ZHONGKAO_WORD_FORM = "新中考词性转换";
export const ZHONGKAO_FIRST_LETTER = "新中考首字母填空";
export const ZHONGKAO_QA = "新中考回答问题";

const PROFILES: ZhongkaoTypeProfile[] = [
  {
    name: ZHONGKAO_WORD_BANK,
    answerMode: "blank",
    stemRows: 10,
    stemPlaceholder: "短文，空写成 ____ (1)\n\n词库：\nA. however\nB. discover\nC. polite",
    entryHint: "选词填空存成一篇。词库写在题干里，选项留空。答案按空填写词库中的词。",
    optionsExtra: "词库写在题干里，这一栏留空",
    answerExtra: "一空一格，填词库中的词。同一空多种写法用 | 分隔。",
    allowAdd: true,
    addLabel: "添加一空",
    slotKind: "blank",
    slotRows: 1,
    slotPlaceholder: "如 however",
    examHint: "从题干词库里选词填空，每空一词。",
    unitLabel: "空",
  },
  {
    name: ZHONGKAO_WORD_FORM,
    answerMode: "word",
    stemRows: 4,
    stemPlaceholder: "The ______ (win) of the game was a girl from our class.",
    entryHint: "词性转换一题一句。括号里的原词留在题干，答案只写变形后的词。",
    optionsExtra: "本题无选项，请留空",
    answerExtra: "只填变形后的词，不要把原词或整句再写一遍。",
    allowAdd: false,
    addLabel: "添加一词",
    slotKind: "blank",
    slotRows: 1,
    slotPlaceholder: "如 winner",
    examHint: "根据括号里的词写出正确形式。",
    unitLabel: "词",
  },
  {
    name: ZHONGKAO_FIRST_LETTER,
    answerMode: "blank",
    stemRows: 10,
    stemPlaceholder: "Students should h_____ a habit of reading every day.",
    entryHint: "首字母填空存成一篇。首字母留在题干里，选项留空，答案写完整单词。",
    optionsExtra: "本题无选项，请留空",
    answerExtra: "一空一格，填写完整单词。同一空多种写法用 | 分隔。",
    allowAdd: true,
    addLabel: "添加一空",
    slotKind: "blank",
    slotRows: 1,
    slotPlaceholder: "如 have",
    examHint: "根据首字母和语境填写完整单词。",
    unitLabel: "空",
  },
  {
    name: ZHONGKAO_QA,
    answerMode: "short",
    stemRows: 10,
    stemPlaceholder: "短文全文\n\n1. What was the main goal?\n2. Why did Liang feel nervous?",
    entryHint: "回答问题存成一题：题干含短文和全部问题。按问填写可接受答案，不要写成续写。",
    optionsExtra: "本题无选项，请留空",
    answerExtra: "每问一格。同一问多种可接受说法用 | 分隔。",
    allowAdd: true,
    addLabel: "添加一问",
    slotKind: "short",
    slotRows: 3,
    slotPlaceholder: "根据短文作答，多种说法用 | 分隔",
    examHint: "根据短文简答。每问单独填写，意思对即可。",
    unitLabel: "问",
  },
];

const BY_NAME = new Map(PROFILES.map((item) => [item.name, item]));

export function zhongkaoProfile(typeName?: string | null): ZhongkaoTypeProfile | null {
  return BY_NAME.get((typeName || "").trim()) || null;
}

function numberedQuestionCount(stem?: string | null): number {
  const found = new Set<number>();
  const re = /(?:^|\n)\s*(\d{1,2})\s*[.．、:：)）]\s+\S/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stem || ""))) {
    found.add(Number(match[1]));
  }
  return found.size;
}

export function zhongkaoSlotCount(
  profile: ZhongkaoTypeProfile,
  stem?: string | null,
  answers?: AnswerItem[] | null,
): number {
  const answered = answers?.length || 0;
  if (profile.answerMode === "word") return Math.max(answered, 1);
  if (profile.answerMode === "short") return Math.max(numberedQuestionCount(stem), answered, 1);
  return Math.max(countStemBlanks(stem || ""), answered, 1);
}

export function zhongkaoAnswerSlots(
  profile: ZhongkaoTypeProfile,
  count: number,
): ZhongkaoSlotSpec[] {
  return Array.from({ length: count }, (_, index) => ({
    kind: profile.slotKind,
    label:
      profile.answerMode === "word"
        ? "变形后的词"
        : profile.answerMode === "short"
          ? `第 ${index + 1} 题`
          : `第 ${index + 1} 空`,
    rows: profile.slotRows,
    placeholder: profile.slotPlaceholder,
  }));
}
