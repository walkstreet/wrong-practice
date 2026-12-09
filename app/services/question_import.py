"""把识别草稿收成错题入库参数。识别页和对话录入共用这一套校验。"""

from __future__ import annotations

from typing import Any

from pydantic import ValidationError

from app import models, schemas


class ImportRejected(ValueError):
    def __init__(self, detail: str) -> None:
        self.detail = detail
        super().__init__(detail)


def answers_ready(answers: list[Any] | None) -> bool:
    if not answers:
        return False
    for answer in answers:
        if answer is None:
            continue
        if isinstance(answer, str) and answer.strip():
            return True
        if isinstance(answer, list) and any(str(part).strip() for part in answer):
            return True
    return False


def drafts_to_creates(
    items: list[schemas.AiExtractDraftItem],
    *,
    trace_id: str | None,
    raw_text: str | None,
    image_urls: list[str],
    model_name: str | None,
    via: str,
    ingest_source: models.IngestSource,
) -> list[schemas.WrongQuestionCreate]:
    selected = [item for item in items if item.selected]
    if not selected:
        raise ImportRejected("请至少勾选一道题再确认导入")

    payloads: list[schemas.WrongQuestionCreate] = []
    for idx, item in enumerate(selected, start=1):
        if not item.stem.strip():
            raise ImportRejected(f"第 {idx} 题题干不能为空")
        if item.question_type_id is None:
            raise ImportRejected(f"第 {idx} 题请选择题型")
        if not item.knowledge_tag_ids:
            raise ImportRejected(f"第 {idx} 题请至少选择一个知识点")
        if not answers_ready(item.correct_answer):
            raise ImportRejected(f"第 {idx} 题请填写正确答案")
        try:
            payloads.append(
                schemas.WrongQuestionCreate(
                    stem=item.stem.strip(),
                    options=item.options,
                    correct_answer=item.correct_answer,
                    wrong_answer=[],
                    question_type_id=item.question_type_id,
                    knowledge_tag_ids=item.knowledge_tag_ids,
                    difficulty=item.difficulty,
                    source=item.source,
                    note=item.note,
                    ocr_raw_text=raw_text,
                    ocr_payload={
                        "draft_id": trace_id,
                        "local_id": item.local_id,
                        "confidence": item.confidence,
                        "warnings": item.warnings,
                        "model": model_name,
                        "image_urls": image_urls,
                        "via": via,
                    },
                    ingest_source=ingest_source,
                )
            )
        except (ValidationError, ValueError) as exc:
            raise ImportRejected(f"第 {idx} 题校验失败: {exc}") from exc
    return payloads
