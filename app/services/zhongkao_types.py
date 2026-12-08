"""上海新中考英语卷面题型。与单项选择、完形等常用题型分开存放。"""

from __future__ import annotations

ZHONGKAO_WORD_BANK = "新中考选词填空"
ZHONGKAO_WORD_FORM = "新中考词性转换"
ZHONGKAO_FIRST_LETTER = "新中考首字母填空"
ZHONGKAO_QA = "新中考回答问题"

ZHONGKAO_TYPE_NAMES = (
    ZHONGKAO_WORD_BANK,
    ZHONGKAO_WORD_FORM,
    ZHONGKAO_FIRST_LETTER,
    ZHONGKAO_QA,
)

ZHONGKAO_LONG_FORM = frozenset({ZHONGKAO_WORD_BANK, ZHONGKAO_FIRST_LETTER, ZHONGKAO_QA})

_FOCUS = {
    ZHONGKAO_WORD_BANK: """请特别注意（新中考选词填空）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。按空说明为什么用词库里的这个词，以及近义项为什么排除。
3. 正确答案必须严格对应上方【正确答案】，不要改写成别的词。""",
    ZHONGKAO_WORD_FORM: """请特别注意（新中考词性转换）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。说明括号里的原词为什么变成这个形式（词性、时态、比较级等）。
3. 正确答案只是变形后的词，必须严格对应上方【正确答案】。""",
    ZHONGKAO_FIRST_LETTER: """请特别注意（新中考首字母填空）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。结合首字母和上下文说明完整单词，以及词形为什么这样写。
3. 正确答案必须是完整单词，严格对应上方【正确答案】。""",
    ZHONGKAO_QA: """请特别注意（新中考回答问题）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。按小题说明短文依据，并点出可接受的不同说法。
3. 这是简答，不要当成续写或书面表达。正确答案必须严格对应上方【正确答案】。""",
}


def is_zhongkao_type(name: str | None) -> bool:
    return (name or "").strip() in ZHONGKAO_TYPE_NAMES


def is_zhongkao_long_form(name: str | None) -> bool:
    return (name or "").strip() in ZHONGKAO_LONG_FORM


def zhongkao_focus_hint(name: str | None) -> str | None:
    return _FOCUS.get((name or "").strip())
