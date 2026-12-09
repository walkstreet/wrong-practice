"""上海新中考英语卷面题型。与单项选择、完形等常用题型分开存放。"""

from __future__ import annotations

import re
from typing import Any

ZHONGKAO_GRAMMAR = "上海新中考语篇语法选择"
ZHONGKAO_WORD_BANK = "上海新中考选词填空"
ZHONGKAO_WORD_FORM = "上海新中考词性转换"
ZHONGKAO_SENTENCE = "上海新中考句式表达"
ZHONGKAO_MULTIMODAL = "上海新中考非连续性文本"
ZHONGKAO_SIX_CHOOSE_FIVE = "上海新中考六选五"
ZHONGKAO_QA = "上海新中考回答问题"

ZHONGKAO_TYPE_NAMES = (
    ZHONGKAO_GRAMMAR,
    ZHONGKAO_WORD_BANK,
    ZHONGKAO_WORD_FORM,
    ZHONGKAO_SENTENCE,
    ZHONGKAO_MULTIMODAL,
    ZHONGKAO_SIX_CHOOSE_FIVE,
    ZHONGKAO_QA,
)

# 选择题保留 options；填空、简答、微写作的材料都在题干里。
_CLEARS_OPTIONS = frozenset(
    {
        ZHONGKAO_WORD_BANK,
        ZHONGKAO_WORD_FORM,
        ZHONGKAO_SENTENCE,
        ZHONGKAO_QA,
    }
)

ZHONGKAO_LONG_FORM = frozenset(ZHONGKAO_TYPE_NAMES)

_NUMBERED_ITEM_RE = re.compile(r"(?:^|\n)\s*(\d{1,2})\s*[.．、:：)）]\s+\S")
_BLANK_RE = re.compile(r"_{2,}\[\d+\]_{2,}|_{3,}")

_FOCUS = {
    ZHONGKAO_GRAMMAR: """请特别注意（上海新中考语篇语法选择）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。按空说明为什么选这个语法形式，以及近选项为什么排除。
3. 正确答案是选项字母，必须严格对应上方【正确答案】。""",
    ZHONGKAO_WORD_BANK: """请特别注意（上海新中考选词填空）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。按空说明为什么用这一组词库里的这个词，以及多余项为什么排除。每组词只能用一次。
3. 正确答案必须严格对应上方【正确答案】，不要改写成别的词。""",
    ZHONGKAO_WORD_FORM: """请特别注意（上海新中考词性转换）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。按空说明括号里的原词为什么变成这个形式（词性、时态、比较级等）。
3. 正确答案是变形后的词，必须严格对应上方【正确答案】。""",
    ZHONGKAO_SENTENCE: """请特别注意（上海新中考句式表达）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。按句说明中文提示对应的句式（宾语从句、感叹句、whether/if 等），并点出可接受的不同说法。
3. 这是补全对话里的句子，不是整篇写作。正确答案必须严格对应上方【正确答案】。""",
    ZHONGKAO_MULTIMODAL: """请特别注意（上海新中考非连续性文本）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。按小题说明海报、通知或图表里的依据，以及干扰项为什么错。
3. 正确答案是选项字母，必须严格对应上方【正确答案】。""",
    ZHONGKAO_SIX_CHOOSE_FIVE: """请特别注意（上海新中考六选五）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。按空说明为什么选这句，以及多余的那句为什么不能填。
3. 正确答案是选项字母，必须严格对应上方【正确答案】。""",
    ZHONGKAO_QA: """请特别注意（上海新中考回答问题）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。前几问按小题说明短文依据，并点出可接受的不同说法；最后一问是约 30 词的开放微写作，给内容要点和语言要求，不要当成续写故事。
3. 简答必须严格对应上方【正确答案】；微写作只对照要点，不要求唯一措辞。""",
}


def is_zhongkao_type(name: str | None) -> bool:
    return (name or "").strip() in ZHONGKAO_TYPE_NAMES


def is_zhongkao_long_form(name: str | None) -> bool:
    return (name or "").strip() in ZHONGKAO_LONG_FORM


def clears_options(name: str | None) -> bool:
    return (name or "").strip() in _CLEARS_OPTIONS


def zhongkao_focus_hint(name: str | None) -> str | None:
    return _FOCUS.get((name or "").strip())


def _unwrap_answers(value: Any) -> list[Any]:
    if value is None:
        return []
    if isinstance(value, list):
        current = value
        while isinstance(current, list) and len(current) == 1 and isinstance(current[0], list):
            current = current[0]
        return current if isinstance(current, list) else [current]
    return [value]


def _filled_count(correct_answer: Any) -> int:
    return sum(
        1
        for item in _unwrap_answers(correct_answer)
        if not (item is None or (isinstance(item, str) and not str(item).strip()))
    )


def _numbered_count(stem: str | None) -> int:
    return len({int(match.group(1)) for match in _NUMBERED_ITEM_RE.finditer(stem or "")})


def _blank_count(stem: str | None) -> int:
    return len(_BLANK_RE.findall(stem or ""))


def zhongkao_slot_kinds(
    name: str | None,
    stem: str | None = None,
    correct_answer: Any = None,
) -> list[str] | None:
    """仅六选五和「5+1」需要显式格子。选择题走二维 options，填空走答案数组。"""
    key = (name or "").strip()
    answered = _filled_count(correct_answer)
    if key == ZHONGKAO_QA:
        count = max(_numbered_count(stem), answered, 2)
        return ["short"] * (count - 1) + ["writing"]
    if key == ZHONGKAO_SIX_CHOOSE_FIVE:
        count = max(_blank_count(stem), answered, 1)
        return ["choice"] * count
    return None


def zhongkao_fill_count(
    name: str | None,
    stem: str | None = None,
    correct_answer: Any = None,
) -> int | None:
    """六选五的选项是共享句子库，作答仍按空计。"""
    kinds = zhongkao_slot_kinds(name, stem, correct_answer)
    if (name or "").strip() != ZHONGKAO_SIX_CHOOSE_FIVE or not kinds:
        return None
    return len(kinds)
