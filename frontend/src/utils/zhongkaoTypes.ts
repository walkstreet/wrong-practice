import type { AnswerItem } from "../types";
import { countStemBlanks } from "./fillBlanks";

export type ZhongkaoAnswerMode = "blank" | "choice" | "shared" | "short" | "mixed";
export type ZhongkaoSlotKind = "blank" | "short" | "choice" | "writing";

export interface ZhongkaoSlotSpec {
  kind: ZhongkaoSlotKind;
  label: string;
  rows: number;
  placeholder: string;
}

export interface ZhongkaoTypeProfile {
  name: string;
  answerMode: ZhongkaoAnswerMode;
  /** 为 false 时选项列留空，词库、原词、中文提示都写在题干。 */
  storesOptions: boolean;
  /** 最后一格是开放微写作，前面是简答。 */
  trailingWriting: boolean;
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
  /** 学生作答框里的提示。录入端仍用 slotPlaceholder。 */
  examPlaceholder?: string;
  examHint: string;
  unitLabel: string;
}

export const ZHONGKAO_GRAMMAR = "新中考语篇语法选择";
export const ZHONGKAO_WORD_BANK = "新中考选词填空";
export const ZHONGKAO_WORD_FORM = "新中考词性转换";
export const ZHONGKAO_SENTENCE = "新中考句式表达";
export const ZHONGKAO_MULTIMODAL = "新中考非连续性文本";
export const ZHONGKAO_SIX_CHOOSE_FIVE = "新中考六选五";
export const ZHONGKAO_QA = "新中考回答问题";

const PROFILES: ZhongkaoTypeProfile[] = [
  {
    name: ZHONGKAO_GRAMMAR,
    answerMode: "choice",
    storesOptions: true,
    trailingWriting: false,
    stemRows: 10,
    stemPlaceholder: "短文，空写成 ____ (1)",
    entryHint: "语篇语法选择存成一篇。题干只写短文和空，每空的 A/B/C/D 写在选项里，一行一组。",
    optionsExtra: "每行一组四个选项，用 | 分隔。例如：A. change | B. changing | C. to change | D. changed",
    answerExtra: "每空填一个字母。",
    allowAdd: true,
    addLabel: "添加一空",
    slotKind: "choice",
    slotRows: 1,
    slotPlaceholder: "如 C",
    examHint: "选择每空正确的语法形式。",
    unitLabel: "空",
  },
  {
    name: ZHONGKAO_WORD_BANK,
    answerMode: "blank",
    storesOptions: false,
    trailingWriting: false,
    stemRows: 10,
    stemPlaceholder: "A. actually  B. reduce  C. habit  D. normal  E. instead\n\n短文，空写成 ____ (11)",
    entryHint: "方框选词填空可含多组。每组是五词四空，词库写在对应短文前面，选项留空，答案按空填写词库中的词。",
    optionsExtra: "词库写在题干里，这一栏留空",
    answerExtra: "一空一格，填词库中的词。同一空多种写法用 | 分隔。",
    allowAdd: true,
    addLabel: "添加一空",
    slotKind: "blank",
    slotRows: 1,
    slotPlaceholder: "如 habit",
    examHint: "从对应词库里选词填空，每词只用一次。",
    unitLabel: "空",
  },
  {
    name: ZHONGKAO_WORD_FORM,
    answerMode: "blank",
    storesOptions: false,
    trailingWriting: false,
    stemRows: 8,
    stemPlaceholder: "短文。空写成 ____ (19) (patient)，括号里留原词。",
    entryHint: "语篇词性转换存成一篇。括号里的原词留在题干，选项留空，答案按空只写变形后的词。",
    optionsExtra: "本题无选项，请留空",
    answerExtra: "一空一格，只填变形后的词。同一空多种写法用 | 分隔。",
    allowAdd: true,
    addLabel: "添加一空",
    slotKind: "blank",
    slotRows: 1,
    slotPlaceholder: "如 patience",
    examHint: "根据括号里的词写出正确形式。",
    unitLabel: "空",
  },
  {
    name: ZHONGKAO_SENTENCE,
    answerMode: "short",
    storesOptions: false,
    trailingWriting: false,
    stemRows: 8,
    stemPlaceholder: "Scene: Tom and Amy are talking about the Science Festival.\n\nTom: Have you heard about it?\nAmy: Yes! Our teacher told us ____ （机器人比赛将在学校礼堂举行）.",
    entryHint: "情境化句式表达存成一段对话。中文提示留在题干，选项留空，按句填写英文。",
    optionsExtra: "本题无选项，请留空",
    answerExtra: "每句一格。同一句多种可接受说法用 | 分隔。",
    allowAdd: true,
    addLabel: "添加一句",
    slotKind: "short",
    slotRows: 2,
    slotPlaceholder: "补全后的英文，多种说法用 | 分隔",
    examPlaceholder: "写出补全后的英文",
    examHint: "根据中文提示补全对话中的句子。",
    unitLabel: "句",
  },
  {
    name: ZHONGKAO_MULTIMODAL,
    answerMode: "choice",
    storesOptions: true,
    trailingWriting: false,
    stemRows: 10,
    stemPlaceholder: "海报、通知或图表全文\n\n28. If a student visits with both parents, how much do they pay?",
    entryHint: "非连续性文本存成一篇。海报或通知写在题干，每小题的 A/B/C/D 写在选项里，一行一组。",
    optionsExtra: "每行一组四个选项，用 | 分隔",
    answerExtra: "每小题填一个字母。",
    allowAdd: true,
    addLabel: "添加一小题",
    slotKind: "choice",
    slotRows: 1,
    slotPlaceholder: "如 B",
    examHint: "根据海报、通知或图表选择答案。",
    unitLabel: "题",
  },
  {
    name: ZHONGKAO_SIX_CHOOSE_FIVE,
    answerMode: "shared",
    storesOptions: true,
    trailingWriting: false,
    stemRows: 10,
    stemPlaceholder: "短文，空写成 ____ (41)",
    entryHint: "六选五存成一篇。六个句子写在选项里，只写一行，用 | 分隔。答案按空填字母，有一句是多余的。",
    optionsExtra: "六个句子写在同一行，用 | 分隔。例如：A. However, ... | B. Fortunately, ...",
    answerExtra: "每空填一个字母，按空序。不要把多余句填进去。",
    allowAdd: true,
    addLabel: "添加一空",
    slotKind: "choice",
    slotRows: 1,
    slotPlaceholder: "如 B",
    examHint: "从 A–F 中选句还原，有一句多余。",
    unitLabel: "空",
  },
  {
    name: ZHONGKAO_QA,
    answerMode: "mixed",
    storesOptions: false,
    trailingWriting: true,
    stemRows: 12,
    stemPlaceholder: "短文全文\n\n46. What physical reactions did Leo have?\n51. What did he achieve? Explain in about 30 words.",
    entryHint: "“5+1”存成一题：题干含短文、五道简答和最后的微写作。选项留空。前面按问填写可接受答案，最后一格写约 30 词的范文或要点。",
    optionsExtra: "本题无选项，请留空",
    answerExtra: "前几问每问一格，多种说法用 | 分隔。最后一格是微写作范文或评分要点。",
    allowAdd: true,
    addLabel: "添加一问",
    slotKind: "short",
    slotRows: 3,
    slotPlaceholder: "根据短文作答，多种说法用 | 分隔",
    examPlaceholder: "根据短文简答",
    examHint: "前几问根据短文简答，最后一问写约 30 词。",
    unitLabel: "题",
  },
];

const BY_NAME = new Map(PROFILES.map((item) => [item.name, item]));

export function zhongkaoProfile(typeName?: string | null): ZhongkaoTypeProfile | null {
  return BY_NAME.get((typeName || "").trim()) || null;
}

export function zhongkaoClearsOptions(typeName?: string | null): boolean {
  const profile = zhongkaoProfile(typeName);
  return Boolean(profile && !profile.storesOptions);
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
  if (profile.trailingWriting) return Math.max(numberedQuestionCount(stem), answered, 2);
  if (profile.answerMode === "short") return Math.max(numberedQuestionCount(stem), answered, 1);
  if (profile.answerMode === "blank" || profile.answerMode === "shared") {
    return Math.max(countStemBlanks(stem || ""), answered, 1);
  }
  return Math.max(answered, 1);
}

export function zhongkaoAnswerSlots(
  profile: ZhongkaoTypeProfile,
  count: number,
): ZhongkaoSlotSpec[] {
  return Array.from({ length: count }, (_, index) => {
    const writing = profile.trailingWriting && index === count - 1;
    return {
      kind: writing ? "writing" : profile.slotKind,
      label: writing
        ? "微写作"
        : profile.answerMode === "short"
          ? `第 ${index + 1} 句`
          : profile.answerMode === "mixed"
            ? `第 ${index + 1} 题`
            : `第 ${index + 1} 空`,
      rows: writing ? 6 : profile.slotRows,
      placeholder: writing ? "约 30 词的范文或评分要点，可换行" : profile.slotPlaceholder,
    };
  });
}
