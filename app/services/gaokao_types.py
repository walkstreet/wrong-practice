"""上海高考英语笔试题型。听力已并入机考，这里只收笔试八种。"""

from __future__ import annotations

import re
from typing import Any

GAOKAO_GRAMMAR = "上海高考语法填空"
GAOKAO_WORD_BANK = "上海高考十一选十"
GAOKAO_CLOZE = "上海高考完形填空"
GAOKAO_READING = "上海高考阅读理解"
GAOKAO_SIX_CHOOSE_FOUR = "上海高考六选四"
GAOKAO_SUMMARY = "上海高考概要写作"
GAOKAO_TRANSLATION = "上海高考中译英"
GAOKAO_WRITING = "上海高考写作"

GAOKAO_TYPE_NAMES = (
    GAOKAO_GRAMMAR,
    GAOKAO_WORD_BANK,
    GAOKAO_CLOZE,
    GAOKAO_READING,
    GAOKAO_SIX_CHOOSE_FOUR,
    GAOKAO_SUMMARY,
    GAOKAO_TRANSLATION,
    GAOKAO_WRITING,
)

_CLEARS_OPTIONS = frozenset(
    {
        GAOKAO_GRAMMAR,
        GAOKAO_SUMMARY,
        GAOKAO_TRANSLATION,
        GAOKAO_WRITING,
    }
)
_SHARED = frozenset({GAOKAO_WORD_BANK, GAOKAO_SIX_CHOOSE_FOUR})
_WRITING = frozenset({GAOKAO_SUMMARY, GAOKAO_WRITING})

_NUMBERED_ITEM_RE = re.compile(r"(?:^|\n)\s*(\d{1,2})\s*[.．、:：)）]\s+\S")
_BLANK_RE = re.compile(r"_{2,}\[\d+\]_{2,}|_{3,}")

_FOCUS = {
    GAOKAO_GRAMMAR: """请特别注意（上海高考语法填空）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。有提示词的空只改变动词形式，不改词性；没有提示词的空只填一个虚词。按空说明理由。
3. 正确答案必须严格对应上方【正确答案】。""",
    GAOKAO_WORD_BANK: """请特别注意（上海高考十一选十）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。按空说明为什么选这个词，以及多余的那个词为什么不能用。每个词只用一次。
3. 正确答案必须严格对应上方【正确答案】。""",
    GAOKAO_CLOZE: """请特别注意（上海高考完形填空）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。按空说明上下文依据，以及干扰项为什么排除。
3. 正确答案是选项字母，必须严格对应上方【正确答案】。""",
    GAOKAO_READING: """请特别注意（上海高考阅读理解）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。按小题说明短文依据，以及干扰项为什么错。
3. 正确答案是选项字母，必须严格对应上方【正确答案】。""",
    GAOKAO_SIX_CHOOSE_FOUR: """请特别注意（上海高考六选四）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。按空说明为什么选这句，以及多余的两句为什么不能填。
3. 正确答案是选项字母，必须严格对应上方【正确答案】。""",
    GAOKAO_SUMMARY: """请特别注意（上海高考概要写作）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。说明原文主干和支干，并给出 60 词以内的概括要点。不要照抄原文，也不要写成读后续写。
3. 范文只作参照，不要求唯一措辞。""",
    GAOKAO_TRANSLATION: """请特别注意（上海高考中译英）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。按句说明中文对应的结构和可接受的不同译法。
3. 正确答案必须严格对应上方【正确答案】。""",
    GAOKAO_WRITING: """请特别注意（上海高考写作）：
1. 不要做句子成分分析。sentence_analyses 必须是空数组。
2. 只返回 solving_analysis。按题目要求给内容和语言要点，120 词左右。不要写成概要或读后续写。
3. 范文只作参照，不要求唯一措辞。""",
}


def is_gaokao_type(name: str | None) -> bool:
    return (name or "").strip() in GAOKAO_TYPE_NAMES


def clears_options(name: str | None) -> bool:
    return (name or "").strip() in _CLEARS_OPTIONS


def flattens_shared_options(name: str | None) -> bool:
    return (name or "").strip() in _SHARED


def gaokao_focus_hint(name: str | None) -> str | None:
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


def gaokao_slot_kinds(
    name: str | None,
    stem: str | None = None,
    correct_answer: Any = None,
) -> list[str] | None:
    """语法填空走答案数组。共享选词/选句、翻译和写作需要显式格子。"""
    key = (name or "").strip()
    answered = _filled_count(correct_answer)
    if key in _WRITING:
        return ["writing"]
    if key == GAOKAO_TRANSLATION:
        count = max(_numbered_count(stem), answered, 1)
        return ["short"] * count
    if key in _SHARED:
        count = max(_blank_count(stem), answered, 1)
        return ["choice"] * count
    return None


def gaokao_fill_count(
    name: str | None,
    stem: str | None = None,
    correct_answer: Any = None,
) -> int | None:
    key = (name or "").strip()
    if key in _WRITING:
        return 1
    if key == GAOKAO_GRAMMAR:
        count = max(_blank_count(stem), _filled_count(correct_answer))
        return count or None
    kinds = gaokao_slot_kinds(name, stem, correct_answer)
    if key not in _SHARED and key != GAOKAO_TRANSLATION:
        return None
    return len(kinds) if kinds else None
