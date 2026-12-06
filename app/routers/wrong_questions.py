from datetime import datetime
from pathlib import Path
import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, UploadFile
from sqlalchemy.orm import Session

from app import crud, models, schemas
from app.deps import get_db, require
from app.permissions import Permission, can_access_wrong_question, can_edit_wrong_question, is_org_admin, is_superadmin
from app.services import ai_import_drafts, entry_agent, llm as llm_service
from app.services.question_analysis import persist_question_ai_analysis, schedule_question_analysis
from app.services.question_import import ImportRejected, drafts_to_creates

router = APIRouter(prefix="/api/v1", tags=["wrong-questions"])

UPLOAD_DIR = Path(__file__).resolve().parents[2] / "uploads" / "ai-import"
ALLOWED_IMAGE_TYPES = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
}
MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_IMAGES = 5
MANAGE_FORBIDDEN = "只能改删自己录入的题目，或由机构管理员改本机构题目"


def _require_manage(actor, item, *, deleted_ok: bool = False, not_found: str = "Wrong question not found"):
    if not item or (item.deleted and not deleted_ok) or (not item.deleted and deleted_ok):
        raise HTTPException(status_code=404, detail=not_found)
    if not can_edit_wrong_question(actor, item):
        raise HTTPException(status_code=403, detail=MANAGE_FORBIDDEN)
    return item


@router.post("/wrong-questions", response_model=schemas.WrongQuestionOut)
def create_wrong_question(
    payload: schemas.WrongQuestionCreate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_CREATE),
) -> schemas.WrongQuestionOut:
    item = crud.create_wrong_question(db, payload, created_by=actor.id)
    crud.write_activity_log(
        db,
        actor=actor,
        action="question.create",
        resource_type="wrong_question",
        resource_id=item.id,
        summary=f"{actor.username} 录入题目 #{item.id}「{crud._stem_snippet(item.stem)}」",
        commit=True,
    )
    schedule_question_analysis(background_tasks, [item.id])
    return crud.serialize_wrong_questions(db, [item], actor)[0]


@router.post("/wrong-questions/ocr", response_model=schemas.WrongQuestionOut)
def ingest_wrong_question_by_ocr(
    payload: schemas.OCRIngestRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_CREATE),
) -> schemas.WrongQuestionOut:
    # V1: OCR engine can be plugged here. For now, if extracted is not provided,
    # this endpoint stores raw OCR text and expects client to pass structured fields.
    if not payload.extracted:
        raise HTTPException(
            status_code=422,
            detail="For V1 scaffold, extracted structured fields are required",
        )

    data = payload.extracted.model_copy(update={"ocr_raw_text": payload.raw_text})
    create_payload = schemas.WrongQuestionCreate(
        **data.model_dump(),
        ingest_source=models.IngestSource.ocr,
    )
    item = crud.create_wrong_question(db, create_payload, created_by=actor.id)
    crud.write_activity_log(
        db,
        actor=actor,
        action="question.create",
        resource_type="wrong_question",
        resource_id=item.id,
        summary=f"{actor.username} 通过 OCR 录入题目 #{item.id}",
        commit=True,
    )
    schedule_question_analysis(background_tasks, [item.id])
    return crud.serialize_wrong_questions(db, [item], actor)[0]


def _active_knowledge_tags_with_paths(db: Session) -> list[dict]:
    all_tags = (
        db.query(models.KnowledgeTag)
        .filter(models.KnowledgeTag.status == "active")
        .all()
    )
    tag_by_id = {t.id: t for t in all_tags}

    def tag_path_name(tag: models.KnowledgeTag) -> str:
        parts: list[str] = []
        current: models.KnowledgeTag | None = tag
        guard: set[int] = set()
        while current is not None and current.id not in guard:
            guard.add(current.id)
            parts.append(current.name)
            if current.parent_id is None:
                break
            current = tag_by_id.get(current.parent_id)
        parts.reverse()
        return " / ".join(parts)

    knowledge_tags = [{"id": t.id, "name": tag_path_name(t)} for t in all_tags]
    knowledge_tags.sort(key=lambda x: x["name"])
    return knowledge_tags


@router.post("/wrong-questions/suggest-knowledge-tags", response_model=schemas.SuggestKnowledgeTagsOut, dependencies=[require(Permission.QUESTION_CREATE)])
async def suggest_knowledge_tags(
    payload: schemas.SuggestKnowledgeTagsIn,
    db: Session = Depends(get_db),
) -> schemas.SuggestKnowledgeTagsOut:
    knowledge_tags = _active_knowledge_tags_with_paths(db)
    if not knowledge_tags:
        raise HTTPException(status_code=422, detail="知识点目录为空")

    try:
        items, warnings, model = await llm_service.suggest_knowledge_tags(
            stem=payload.stem,
            options=payload.options,
            correct_answer=payload.correct_answer,
            wrong_answer=payload.wrong_answer,
            question_type_name=payload.question_type_name,
            note=payload.note,
            knowledge_tags=knowledge_tags,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"知识点推荐失败: {exc}") from exc

    return schemas.SuggestKnowledgeTagsOut(
        knowledge_tag_ids=[item["id"] for item in items],
        items=[schemas.SuggestKnowledgeTagItem.model_validate(item) for item in items],
        model=model,
        warnings=warnings,
    )


@router.post("/wrong-questions/ai-extract", response_model=schemas.AiExtractOut, dependencies=[require(Permission.QUESTION_CREATE)])
async def ai_extract_wrong_questions(
    files: list[UploadFile] = File(..., description="试卷/错题图片，最多 5 张"),
    db: Session = Depends(get_db),
) -> schemas.AiExtractOut:
    if not files:
        raise HTTPException(status_code=422, detail="请至少上传一张图片")
    if len(files) > MAX_IMAGES:
        raise HTTPException(status_code=422, detail=f"最多上传 {MAX_IMAGES} 张图片")

    images: list[tuple[str, bytes]] = []
    image_urls: list[str] = []
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

    for upload in files:
        content_type = (upload.content_type or "").split(";")[0].strip().lower()
        if content_type not in ALLOWED_IMAGE_TYPES:
            raise HTTPException(
                status_code=422,
                detail=f"不支持的图片类型: {upload.content_type or 'unknown'}，仅支持 JPEG/PNG/WebP/GIF",
            )
        raw = await upload.read()
        if not raw:
            raise HTTPException(status_code=422, detail=f"图片为空: {upload.filename or 'unnamed'}")
        if len(raw) > MAX_IMAGE_BYTES:
            raise HTTPException(status_code=422, detail="单张图片不能超过 10MB")

        ext = ALLOWED_IMAGE_TYPES[content_type]
        filename = f"{uuid.uuid4().hex}{ext}"
        path = UPLOAD_DIR / filename
        path.write_bytes(raw)
        image_urls.append(f"/uploads/ai-import/{filename}")
        images.append((content_type, raw))

    question_types = [
        {"id": t.id, "name": t.name, "category": t.category}
        for t in db.query(models.QuestionType)
        .filter(models.QuestionType.status == "active")
        .order_by(models.QuestionType.sort_order.asc(), models.QuestionType.id.asc())
        .all()
    ]
    knowledge_tags = _active_knowledge_tags_with_paths(db)

    try:
        items, raw_text, model = await llm_service.extract_questions_from_images(
            images=images,
            question_types=question_types,
            knowledge_tags=knowledge_tags,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"AI 识别失败: {exc}") from exc

    if not items:
        raise HTTPException(status_code=422, detail="未能从图片中识别出题目，请换更清晰的图片或改用手动录入")

    draft = ai_import_drafts.create_draft(
        items=items,
        image_urls=image_urls,
        raw_text=raw_text,
        model=model,
    )
    safe_items: list[schemas.AiExtractDraftItem] = []
    for item in draft.items:
        try:
            safe_items.append(schemas.AiExtractDraftItem.model_validate(item))
        except Exception as exc:
            raise HTTPException(
                status_code=502,
                detail=f"识别结果字段校验失败: {exc}",
            ) from exc

    return schemas.AiExtractOut(
        draft_id=draft.draft_id,
        items=safe_items,
        image_urls=draft.image_urls,
        raw_text=draft.raw_text,
        model=draft.model,
    )


@router.get("/wrong-questions/ai-extract/{draft_id}", response_model=schemas.AiExtractOut, dependencies=[require(Permission.QUESTION_CREATE)])
def get_ai_extract_draft(draft_id: str) -> schemas.AiExtractOut:
    draft = ai_import_drafts.get_draft(draft_id)
    if not draft:
        raise HTTPException(status_code=404, detail="识别草稿不存在或已过期，请重新上传识别")
    return schemas.AiExtractOut(
        draft_id=draft.draft_id,
        items=[schemas.AiExtractDraftItem.model_validate(i) for i in draft.items],
        image_urls=draft.image_urls,
        raw_text=draft.raw_text,
        model=draft.model,
    )


@router.put("/wrong-questions/ai-extract/{draft_id}", response_model=schemas.AiExtractOut, dependencies=[require(Permission.QUESTION_CREATE)])
def update_ai_extract_draft(
    draft_id: str, payload: schemas.AiExtractConfirmIn
) -> schemas.AiExtractOut:
    draft = ai_import_drafts.get_draft(draft_id)
    if not draft:
        raise HTTPException(status_code=404, detail="识别草稿不存在或已过期，请重新上传识别")
    items = [item.model_dump() for item in payload.items]
    updated = ai_import_drafts.update_draft_items(draft_id, items)
    assert updated is not None
    return schemas.AiExtractOut(
        draft_id=updated.draft_id,
        items=[schemas.AiExtractDraftItem.model_validate(i) for i in updated.items],
        image_urls=updated.image_urls,
        raw_text=updated.raw_text,
        model=updated.model,
    )


@router.post("/wrong-questions/ai-extract/{draft_id}/confirm", response_model=schemas.AiExtractConfirmOut)
def confirm_ai_extract_draft(
    draft_id: str,
    payload: schemas.AiExtractConfirmIn,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_CREATE),
) -> schemas.AiExtractConfirmOut:
    draft = ai_import_drafts.get_draft(draft_id)
    # 服务端热重载后内存草稿会丢；只要前端仍提交完整 items，允许继续导入
    raw_text = draft.raw_text if draft else None
    image_urls = draft.image_urls if draft else []
    model_name = draft.model if draft else None

    try:
        create_payloads = drafts_to_creates(
            payload.items,
            trace_id=draft_id,
            raw_text=raw_text,
            image_urls=image_urls,
            model_name=model_name,
            via="ocr",
            ingest_source=models.IngestSource.ocr,
        )
    except ImportRejected as exc:
        raise HTTPException(status_code=422, detail=exc.detail) from exc

    created = crud.create_wrong_questions_batch(db, create_payloads, created_by=actor.id)
    crud.write_activity_log(
        db,
        actor=actor,
        action="question.create",
        resource_type="wrong_question",
        resource_id=created[0].id if created else None,
        summary=f"{actor.username} 通过 AI 导入 {len(created)} 道题目",
        extra={"ids": [q.id for q in created]},
        commit=True,
    )
    schedule_question_analysis(background_tasks, [q.id for q in created])
    if draft:
        ai_import_drafts.delete_draft(draft_id)
    return schemas.AiExtractConfirmOut(
        imported_count=len(created),
        ids=[q.id for q in created],
    )


def _entry_chat_out(result: entry_agent.EntryTurn) -> schemas.EntryChatOut:
    return schemas.EntryChatOut(
        session_id=result.session_id,
        reply=result.reply,
        phase=result.phase,
        image_urls=result.image_urls,
        items=[schemas.EntryChatItem.model_validate(item) for item in result.items],
        imported_count=result.imported_count,
        imported_ids=result.imported_ids,
    )


async def _read_chat_images(files: list[UploadFile]) -> list[tuple[str, bytes]]:
    if len(files) > MAX_IMAGES:
        raise HTTPException(status_code=422, detail=f"最多上传 {MAX_IMAGES} 张图片")
    images: list[tuple[str, bytes]] = []
    for upload in files:
        content_type = (upload.content_type or "").split(";")[0].strip().lower()
        if content_type not in ALLOWED_IMAGE_TYPES:
            raise HTTPException(
                status_code=422,
                detail=f"不支持的图片类型: {upload.content_type or 'unknown'}，仅支持 JPEG/PNG/WebP/GIF",
            )
        raw = await upload.read()
        if not raw:
            raise HTTPException(status_code=422, detail=f"图片为空: {upload.filename or 'unnamed'}")
        if len(raw) > MAX_IMAGE_BYTES:
            raise HTTPException(status_code=422, detail="单张图片不能超过 10MB")
        images.append((content_type, raw))
    return images


@router.post("/wrong-questions/entry-chat", response_model=schemas.EntryChatOut)
async def entry_chat_turn(
    text: str = Form(""),
    session_id: str | None = Form(None),
    files: list[UploadFile] | None = File(default=None),
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_CREATE),
) -> schemas.EntryChatOut:
    images = await _read_chat_images(files or [])
    try:
        result = await entry_agent.handle_user_turn(
            session_id=(session_id or "").strip() or None,
            user_id=actor.id,
            text=text or "",
            images=images,
            db=db,
        )
    except entry_agent.EntryChatError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
    return _entry_chat_out(result)


@router.post("/wrong-questions/entry-chat/{session_id}/confirm", response_model=schemas.EntryChatOut)
async def confirm_entry_chat(
    session_id: str,
    payload: schemas.AiExtractConfirmIn,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_CREATE),
) -> schemas.EntryChatOut:
    try:
        result = await entry_agent.confirm_pending(
            session_id=session_id,
            user_id=actor.id,
            items=payload.items,
            db=db,
            actor=actor,
            background_tasks=background_tasks,
        )
    except entry_agent.EntryChatError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail) from exc
    return _entry_chat_out(result)


@router.get("/wrong-questions/recycle-bin", response_model=schemas.WrongQuestionListOut)
def list_deleted_wrong_questions(
    page: int = 1,
    page_size: int = 20,
    id: int | None = None,
    question_type_id: int | None = None,
    knowledge_tag_id: int | None = None,
    review_status: models.ReviewStatus | None = None,
    keyword: str | None = None,
    organization_id: int | None = None,
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_RESTORE),
) -> schemas.WrongQuestionListOut:
    recycle_scope = "org" if is_superadmin(actor.role) or is_org_admin(actor.role) else "mine"
    total, items = crud.list_wrong_questions(
        db,
        page=page,
        page_size=page_size,
        question_id=id,
        question_type_id=question_type_id,
        knowledge_tag_id=knowledge_tag_id,
        review_status=review_status,
        keyword=keyword,
        deleted=True,
        actor=actor,
        bank_scope=recycle_scope,
        organization_id=organization_id,
    )
    return schemas.WrongQuestionListOut(
        total=total,
        items=crud.serialize_wrong_questions(db, items, actor),
    )


@router.post("/wrong-questions/{question_id}/restore")
def restore_wrong_question(
    question_id: int,
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_RESTORE),
) -> dict[str, str]:
    item = crud.get_wrong_question(db, question_id)
    if not item or not item.deleted or not can_edit_wrong_question(actor, item):
        raise HTTPException(status_code=404, detail="Deleted wrong question not found")
    item.deleted = False
    item.deleted_at = None
    crud.write_activity_log(
        db,
        actor=actor,
        action="question.restore",
        resource_type="wrong_question",
        resource_id=item.id,
        summary=f"{actor.username} 还原题目 #{item.id}「{crud._stem_snippet(item.stem)}」",
    )
    db.commit()
    return {"status": "restored"}


@router.delete("/wrong-questions/recycle-bin/{question_id}")
def permanently_delete_wrong_question(
    question_id: int,
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_RESTORE),
) -> dict[str, str]:
    item = crud.get_wrong_question(db, question_id)
    if not item or not item.deleted or not can_edit_wrong_question(actor, item):
        raise HTTPException(status_code=404, detail="Deleted wrong question not found")
    snippet = crud._stem_snippet(item.stem)
    ok = crud.permanently_delete_wrong_question(db, question_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Deleted wrong question not found")
    crud.write_activity_log(
        db,
        actor=actor,
        action="question.purge",
        resource_type="wrong_question",
        resource_id=question_id,
        summary=f"{actor.username} 彻底删除题目 #{question_id}「{snippet}」",
        commit=True,
    )
    return {"status": "purged"}


@router.delete("/wrong-questions/recycle-bin")
def empty_recycle_bin(
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_RESTORE),
) -> dict[str, int | str]:
    deleted_count = crud.empty_recycle_bin(db, actor=actor)
    crud.write_activity_log(
        db,
        actor=actor,
        action="recycle.empty",
        resource_type="recycle_bin",
        summary=f"{actor.username} 清空回收站，删除 {deleted_count} 条",
        extra={"deleted_count": deleted_count},
        commit=True,
    )
    return {"status": "emptied", "deleted_count": deleted_count}


@router.get("/wrong-questions/bank-access", response_model=schemas.QuestionClaimOut)
def get_my_bank_access(
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_VIEW),
) -> schemas.QuestionClaimOut:
    org_id = getattr(actor, "organization_id", None)
    org = crud.get_organization(db, org_id) if org_id else None
    if not org or not org.public_bank_status:
        raise HTTPException(status_code=404, detail="尚未申请平台公共库")
    return schemas.QuestionClaimOut(
        id=org.id,
        requester_id=actor.id,
        requester_username=actor.username,
        status=models.ClaimRequestStatus(org.public_bank_status),
        reason=org.public_bank_reason,
        reviewer_id=org.public_bank_reviewer_id,
        review_note=org.public_bank_review_note,
        created_at=org.public_bank_requested_at or org.created_at,
        reviewed_at=org.public_bank_reviewed_at,
    )


@router.post("/wrong-questions/bank-access", response_model=schemas.QuestionClaimOut)
def request_bank_access(
    payload: schemas.QuestionClaimCreateIn,
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_VIEW),
) -> schemas.QuestionClaimOut:
    if is_superadmin(actor.role):
        raise HTTPException(status_code=400, detail="超管无需申请，可直接查看全部题目")
    if not is_org_admin(actor.role):
        raise HTTPException(status_code=403, detail="仅机构管理员可以申请平台公共库")
    try:
        org = crud.request_org_public_bank(db, actor, payload.reason)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return schemas.QuestionClaimOut(
        id=org.id,
        requester_id=actor.id,
        requester_username=actor.username,
        status=models.ClaimRequestStatus(org.public_bank_status),
        reason=org.public_bank_reason,
        reviewer_id=org.public_bank_reviewer_id,
        review_note=org.public_bank_review_note,
        created_at=org.public_bank_requested_at or org.created_at,
        reviewed_at=org.public_bank_reviewed_at,
    )


@router.get("/wrong-questions/{question_id}", response_model=schemas.WrongQuestionOut)
def get_wrong_question(
    question_id: int,
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_VIEW),
) -> schemas.WrongQuestionOut:
    item = crud.get_wrong_question(db, question_id)
    if not item or item.deleted:
        raise HTTPException(status_code=404, detail="Wrong question not found")
    if not can_access_wrong_question(actor, item):
        raise HTTPException(status_code=404, detail="Wrong question not found")
    if item.is_public and item.created_by != actor.id and not is_superadmin(actor.role):
        actor_org = getattr(actor, "organization_id", None)
        in_org = actor_org and item.organization_id == actor_org
        if not in_org and not crud.has_bank_view_access(db, actor):
            raise HTTPException(status_code=404, detail="Wrong question not found")
    return crud.serialize_wrong_questions(db, [item], actor)[0]


@router.get("/wrong-questions", response_model=schemas.WrongQuestionListOut)
def list_wrong_questions(
    page: int = 1,
    page_size: int = 20,
    id: int | None = None,
    question_type_id: int | None = None,
    knowledge_tag_id: int | None = None,
    review_status: models.ReviewStatus | None = None,
    error_rate_level: schemas.ErrorRateLevel | None = None,
    difficulty: int | None = None,
    keyword: str | None = None,
    scope: str | None = None,
    organization_id: int | None = None,
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_VIEW),
) -> schemas.WrongQuestionListOut:
    if scope not in (None, "mine", "org", "public", "shared"):
        raise HTTPException(status_code=400, detail="scope 仅支持 mine、org 或 public")
    resolved_scope = "org" if scope == "shared" else (scope or "mine")
    if resolved_scope == "public" and not crud.has_bank_view_access(db, actor) and not is_superadmin(actor.role):
        raise HTTPException(status_code=403, detail="尚未开通平台公共库")
    total, items = crud.list_wrong_questions(
        db,
        page=page,
        page_size=page_size,
        question_id=id,
        question_type_id=question_type_id,
        knowledge_tag_id=knowledge_tag_id,
        review_status=review_status,
        error_rate_level=error_rate_level,
        difficulty=difficulty,
        keyword=keyword,
        deleted=False,
        actor=actor,
        bank_scope=resolved_scope,
        organization_id=organization_id,
    )
    return schemas.WrongQuestionListOut(
        total=total,
        items=crud.serialize_wrong_questions(db, items, actor),
    )


@router.put("/wrong-questions/{question_id}", response_model=schemas.WrongQuestionOut)
def update_wrong_question(
    question_id: int,
    payload: schemas.WrongQuestionUpdate,
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_EDIT),
) -> schemas.WrongQuestionOut:
    item = _require_manage(actor, crud.get_wrong_question(db, question_id))
    item = crud.update_wrong_question(db, item, payload)
    crud.write_activity_log(
        db,
        actor=actor,
        action="question.update",
        resource_type="wrong_question",
        resource_id=item.id,
        summary=f"{actor.username} 编辑题目 #{item.id}「{crud._stem_snippet(item.stem)}」",
        commit=True,
    )
    return crud.serialize_wrong_questions(db, [item], actor)[0]


@router.delete("/wrong-questions/{question_id}")
def delete_wrong_question(
    question_id: int,
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_DELETE),
) -> dict[str, str]:
    item = _require_manage(actor, crud.get_wrong_question(db, question_id))
    item.deleted = True
    item.deleted_at = datetime.utcnow()
    crud.write_activity_log(
        db,
        actor=actor,
        action="question.delete",
        resource_type="wrong_question",
        resource_id=item.id,
        summary=f"{actor.username} 删除题目 #{item.id}「{crud._stem_snippet(item.stem)}」",
    )
    db.commit()
    return {"status": "deleted"}


@router.post("/wrong-questions/publish-batch", response_model=schemas.QuestionPublicBatchOut)
def publish_wrong_questions_batch(
    payload: schemas.QuestionPublicBatchIn,
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_EDIT),
) -> schemas.QuestionPublicBatchOut:
    try:
        updated, skipped, missing = crud.set_questions_public_batch(
            db, actor=actor, question_ids=payload.ids, is_public=True
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    return schemas.QuestionPublicBatchOut(updated=updated, skipped=skipped, missing=missing)


@router.post("/wrong-questions/unpublish-batch", response_model=schemas.QuestionPublicBatchOut)
def unpublish_wrong_questions_batch(
    payload: schemas.QuestionPublicBatchIn,
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_EDIT),
) -> schemas.QuestionPublicBatchOut:
    try:
        updated, skipped, missing = crud.set_questions_public_batch(
            db, actor=actor, question_ids=payload.ids, is_public=False
        )
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    return schemas.QuestionPublicBatchOut(updated=updated, skipped=skipped, missing=missing)


@router.post("/wrong-questions/{question_id}/publish", response_model=schemas.WrongQuestionOut)
def publish_wrong_question(
    question_id: int,
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_EDIT),
) -> schemas.WrongQuestionOut:
    try:
        item = crud.set_question_public(db, actor=actor, question_id=question_id, is_public=True)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return crud.serialize_wrong_questions(db, [item], actor)[0]


@router.post("/wrong-questions/{question_id}/unpublish", response_model=schemas.WrongQuestionOut)
def unpublish_wrong_question(
    question_id: int,
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_EDIT),
) -> schemas.WrongQuestionOut:
    try:
        item = crud.set_question_public(db, actor=actor, question_id=question_id, is_public=False)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return crud.serialize_wrong_questions(db, [item], actor)[0]


@router.post("/wrong-questions/{question_id}/ai-analyze", response_model=schemas.WrongQuestionAiAnalysisOut)
async def analyze_wrong_question_ai(
    question_id: int,
    payload: schemas.WrongQuestionAiAnalyzeIn | None = None,
    db: Session = Depends(get_db),
    actor=require(Permission.QUESTION_ANALYZE),
) -> schemas.WrongQuestionAiAnalysisOut:
    item = _require_manage(actor, crud.get_wrong_question(db, question_id))

    body = payload or schemas.WrongQuestionAiAnalyzeIn()
    focus_sentences = [s.strip() for s in body.focus_sentences if isinstance(s, str) and s.strip()][:3]

    try:
        item = await persist_question_ai_analysis(db, item.id, focus_sentences=focus_sentences)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"AI 分析失败: {exc}") from exc

    return schemas.WrongQuestionAiAnalysisOut(
        sentence_analysis=(item.ai_analysis or {}).get("sentence_analysis"),
        sentence_analyses=(item.ai_analysis or {}).get("sentence_analyses") or [],
        solving_analysis=(item.ai_analysis or {})["solving_analysis"],
        analyzed_at=item.ai_analyzed_at,
        model=item.ai_model or "",
    )
