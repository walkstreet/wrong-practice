"""对话录入：AgentScope 负责看图、筛选和按入库协议整理参数。

真正写入发生在用户核对正确答案之后。导入工具是外部工具，调用时对话会停住，
把题目交回页面；用户确认或改口后，再把结果交还给同一个 Agent 继续说。
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from contextvars import ContextVar
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from fastapi import BackgroundTasks
from sqlalchemy.orm import Session

from app import crud, models, schemas
from app.config import settings
from app.services import llm as llm_service
from app.services.ai_usage import record_ai_usage
from agentscope.tool import ToolBase

from app.services.question_analysis import schedule_question_analysis
from app.services.question_import import ImportRejected, drafts_to_creates

logger = logging.getLogger(__name__)

UPLOAD_DIR = Path(__file__).resolve().parents[2] / "uploads" / "ai-import"
SESSION_TTL_SECONDS = 2 * 60 * 60
MAX_IMAGES = 5
MAX_SETTLE_ROUNDS = 3

SYSTEM_PROMPT = """你是英语错题录入助手。用户会上传题目图片。你负责识别，并调用 import_wrong_questions 把题目按入库协议交出去。页面会把识别到的题目全部列出来，由用户在确认栏勾选要录入的题，并核对正确答案。核对通过后才会真正入库。

流程：
1. 没有图片时，请用户上传，不要调用工具。
2. 有图片但还没识别，或用户又上传了新图片时，先调用 recognize_questions。
3. 识别完成后，把识别到的题目全部交给 import_wrong_questions。不要在对话里追问要哪几题，也不要只给摘要让用户挑选。
4. 只有用户明确点名了范围（只要第 2 题、不要第 5 题、卷面 61 和 62）时才缩小范围。卷面题号对 paper_no；对不上就按全部导入，并在回复里说明对不上的题号。
5. 调用 import_wrong_questions 时：
   - source_index 用识别结果里的序号（从 1 开始）
   - correct_answer 从识别结果原样拷贝，必须是数组；看不清就传 []
   - question_type_name 用识别结果里的题型名
   - knowledge_tag_names 可以留空
   - 不要重写题干，系统会按 source_index 取识别原文
6. 调用导入后立刻停下来。请用户在确认栏勾选要录入的题，并核对正确答案。不要说题目已经录入。
7. 如果工具结果说用户要修改，按他说的改答案或范围，再次导入。
8. 如果工具结果说录入成功，只用一句话告诉用户题号，不要再次导入。
用中文，短一些。"""


class EntryChatError(Exception):
    def __init__(self, status: int, detail: str) -> None:
        self.status = status
        self.detail = detail
        super().__init__(detail)


@dataclass
class ChatImage:
    url: str
    path: Path
    mime: str


@dataclass
class TurnCtx:
    session: "EntrySession"
    db: Session


_turn: ContextVar[TurnCtx | None] = ContextVar("entry_chat_turn", default=None)


@dataclass
class EntryTurn:
    session_id: str
    reply: str
    phase: str
    image_urls: list[str]
    items: list[dict[str, Any]] = field(default_factory=list)
    imported_count: int = 0
    imported_ids: list[int] = field(default_factory=list)


@dataclass
class EntrySession:
    session_id: str
    user_id: int
    created_at: float
    updated_at: float
    images: list[ChatImage] = field(default_factory=list)
    recognized: list[dict[str, Any]] = field(default_factory=list)
    raw_text: str | None = None
    vision_model: str | None = None
    agent: Any = None
    pending: Any = None
    preview: list[dict[str, Any]] = field(default_factory=list)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


_sessions: dict[str, EntrySession] = {}


def _purge(now: float | None = None) -> None:
    current = now if now is not None else time.time()
    for key, session in list(_sessions.items()):
        if current - session.updated_at > SESSION_TTL_SECONDS and not session.lock.locked():
            _sessions.pop(key, None)


def _session_for(session_id: str | None, user_id: int) -> EntrySession:
    _purge()
    if session_id:
        found = _sessions.get(session_id)
        if found is None or found.user_id != user_id:
            raise EntryChatError(404, "对话已过期，请重新开始")
        if time.time() - found.updated_at > SESSION_TTL_SECONDS:
            _sessions.pop(session_id, None)
            raise EntryChatError(404, "对话已过期，请重新开始")
        found.updated_at = time.time()
        return found
    session = EntrySession(
        session_id=uuid.uuid4().hex,
        user_id=user_id,
        created_at=time.time(),
        updated_at=time.time(),
    )
    _sessions[session.session_id] = session
    return session


def _require_turn() -> TurnCtx:
    ctx = _turn.get()
    if ctx is None:
        raise RuntimeError("录入对话上下文丢失")
    return ctx


def _answers_ready(answers: Any) -> bool:
    if not isinstance(answers, list):
        return False
    for answer in answers:
        if answer is None:
            continue
        if isinstance(answer, str) and answer.strip():
            return True
        if isinstance(answer, list) and any(str(part).strip() for part in answer):
            return True
    return False


def _match_name(name: str, catalog: dict[str, int]) -> tuple[int | None, str | None]:
    text = (name or "").strip()
    if not text:
        return None, None
    if text in catalog:
        return catalog[text], text
    for known, item_id in catalog.items():
        if text in known or known in text:
            return item_id, known
    return None, None


def _load_taxonomy(db: Session) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    question_types = [
        {"id": item.id, "name": item.name, "category": item.category}
        for item in db.query(models.QuestionType)
        .filter(models.QuestionType.status == "active")
        .order_by(models.QuestionType.sort_order.asc(), models.QuestionType.id.asc())
        .all()
    ]
    tags = (
        db.query(models.KnowledgeTag)
        .filter(models.KnowledgeTag.status == "active")
        .all()
    )
    by_id = {item.id: item for item in tags}

    def path_name(tag: models.KnowledgeTag) -> str:
        parts: list[str] = []
        current: models.KnowledgeTag | None = tag
        guard: set[int] = set()
        while current is not None and current.id not in guard:
            guard.add(current.id)
            parts.append(current.name)
            if current.parent_id is None:
                break
            current = by_id.get(current.parent_id)
        parts.reverse()
        return " / ".join(parts)

    knowledge_tags = [{"id": item.id, "name": path_name(item)} for item in tags]
    knowledge_tags.sort(key=lambda item: item["name"])
    return question_types, knowledge_tags


def materialize_import(raw_items: Any, recognized: list[dict[str, Any]], db: Session) -> tuple[list[dict[str, Any]], str | None]:
    """把模型交来的协议参数对上识别原文和题型目录。对不上就返回给模型自己改。"""
    if isinstance(raw_items, str):
        try:
            raw_items = json.loads(raw_items)
        except json.JSONDecodeError:
            return [], "items 不是合法 JSON"
    if not isinstance(raw_items, list) or not raw_items:
        return [], "items 不能为空。请传入要录入的题目数组。"
    if not recognized:
        return [], "还没有识别结果。请先调用 recognize_questions。"

    question_types, knowledge_tags = _load_taxonomy(db)
    type_by_name = {str(item["name"]): int(item["id"]) for item in question_types}
    tag_by_name = {str(item["name"]): int(item["id"]) for item in knowledge_tags}
    prepared: list[dict[str, Any]] = []
    seen: set[int] = set()

    for offset, raw in enumerate(raw_items, start=1):
        if not isinstance(raw, dict):
            return [], f"第 {offset} 项不是对象"
        try:
            source_index = int(raw.get("source_index"))
        except (TypeError, ValueError):
            return [], f"第 {offset} 项缺少 source_index"
        if source_index < 1 or source_index > len(recognized):
            return [], f"source_index={source_index} 超出识别结果，当前共 {len(recognized)} 题"
        if source_index in seen:
            continue
        seen.add(source_index)
        source = recognized[source_index - 1]
        answer = raw.get("correct_answer")
        if not _answers_ready(answer):
            answer = source.get("correct_answer") or []
        if not isinstance(answer, list):
            answer = [answer]
        type_name = str(raw.get("question_type_name") or source.get("question_type_name") or "").strip()
        type_id, canonical_type = _match_name(type_name, type_by_name)
        warnings = [str(item) for item in (source.get("warnings") or []) if str(item).strip()]
        if type_id is None:
            return [], f"第 {source_index} 题的题型「{type_name or '空'}」不在目录里，请改成识别结果中的题型名"

        tag_ids: list[int] = []
        tag_names: list[str] = []
        incoming_tags = raw.get("knowledge_tag_names") or []
        if isinstance(incoming_tags, str):
            incoming_tags = [incoming_tags]
        if not isinstance(incoming_tags, list):
            incoming_tags = []
        for tag_name in incoming_tags:
            tag_id, canonical_tag = _match_name(str(tag_name), tag_by_name)
            if tag_id is None:
                warnings.append(f"未能匹配知识点「{tag_name}」")
                continue
            if tag_id not in tag_ids and canonical_tag:
                tag_ids.append(tag_id)
                tag_names.append(canonical_tag)

        difficulty = raw.get("difficulty", source.get("difficulty"))
        try:
            difficulty_i = int(difficulty) if difficulty is not None else None
            if difficulty_i is not None and not 1 <= difficulty_i <= 5:
                difficulty_i = None
        except (TypeError, ValueError):
            difficulty_i = None

        prepared.append(
            {
                "local_id": str(source.get("local_id") or uuid.uuid4()),
                "stem": str(source.get("stem") or ""),
                "options": source.get("options") if isinstance(source.get("options"), list) else [],
                "correct_answer": answer,
                "wrong_answer": [],
                "question_type_id": type_id,
                "question_type_name": canonical_type,
                "knowledge_tag_ids": tag_ids,
                "knowledge_tag_names": tag_names,
                "difficulty": difficulty_i,
                "source": (str(raw.get("source")).strip() if raw.get("source") else source.get("source")),
                "note": (str(raw.get("note")).strip() if raw.get("note") else source.get("note")),
                "confidence": source.get("confidence"),
                "warnings": warnings,
                "selected": True,
                "paper_no": source.get("paper_no"),
            }
        )
    if not prepared:
        return [], "没有可导入的题目"
    return prepared, None


async def _fill_missing_tags(db: Session, items: list[dict[str, Any]]) -> None:
    _, knowledge_tags = _load_taxonomy(db)
    if not knowledge_tags:
        return

    async def fill(item: dict[str, Any]) -> None:
        if item.get("knowledge_tag_ids"):
            return
        stem = str(item.get("stem") or "").strip()
        if not stem:
            return
        try:
            suggested, warnings, _model = await llm_service.suggest_knowledge_tags(
                stem=stem,
                options=item.get("options") or [],
                correct_answer=item.get("correct_answer") or [],
                question_type_name=item.get("question_type_name"),
                note=item.get("note"),
                knowledge_tags=knowledge_tags,
            )
        except Exception as exc:
            logger.info("对话录入知识点推荐失败: %s", exc)
            item["warnings"] = [*(item.get("warnings") or []), "知识点还没标上，请在卡片里选一个"]
            return
        item["knowledge_tag_ids"] = [row["id"] for row in suggested]
        item["knowledge_tag_names"] = [row["name"] for row in suggested]
        if warnings:
            item["warnings"] = [*(item.get("warnings") or []), *warnings]
        if not item["knowledge_tag_ids"]:
            item["warnings"] = [*(item.get("warnings") or []), "知识点还没标上，请在卡片里选一个"]

    await asyncio.gather(*(fill(item) for item in items))


def _save_images(blobs: list[tuple[str, bytes]]) -> list[ChatImage]:
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    saved: list[ChatImage] = []
    for mime, raw in blobs:
        ext = {
            "image/jpeg": ".jpg",
            "image/png": ".png",
            "image/webp": ".webp",
            "image/gif": ".gif",
        }.get(mime)
        if ext is None:
            raise EntryChatError(422, f"不支持的图片类型: {mime}")
        filename = f"{uuid.uuid4().hex}{ext}"
        path = UPLOAD_DIR / filename
        path.write_bytes(raw)
        saved.append(ChatImage(url=f"/uploads/ai-import/{filename}", path=path, mime=mime))
    return saved


def _read_image(image: ChatImage) -> tuple[str, bytes]:
    return image.mime, image.path.read_bytes()


class _RecognizeTool(ToolBase):
    name = "recognize_questions"
    description = "识别当前对话里已经上传的题目图片，返回带序号的题目目录。导入前必须先调用。"
    input_schema = {
        "type": "object",
        "properties": {
            "note": {"type": "string", "description": "可选。用户刚刚说的筛选要求，只作记录。"},
        },
    }
    is_concurrency_safe = False
    is_read_only = True
    is_external_tool = False

    async def check_permissions(self, tool_input: dict[str, Any], context: Any) -> Any:
        from agentscope.permission import PermissionBehavior, PermissionDecision

        del tool_input, context
        return PermissionDecision(behavior=PermissionBehavior.ALLOW, message="识别已上传的题目图片")

    async def call(self, note: str = "", **_extra: Any) -> Any:
        from agentscope.message import TextBlock
        from agentscope.tool import ToolChunk

        del note
        ctx = _require_turn()
        session = ctx.session
        if not session.images:
            return ToolChunk(
                content=[TextBlock(text="还没有图片。请让用户先上传题目截图。")],
                state=_error_state(),
            )
        try:
            question_types, knowledge_tags = _load_taxonomy(ctx.db)
            items, raw_text, model_name = await llm_service.extract_questions_from_images(
                images=[_read_image(image) for image in session.images],
                question_types=question_types,
                knowledge_tags=knowledge_tags,
            )
        except Exception as exc:
            logger.exception("对话录入识别失败")
            return ToolChunk(content=[TextBlock(text=f"识别失败：{exc}")], state=_error_state())
        if not items:
            return ToolChunk(content=[TextBlock(text="没有识别到题目，请让用户换一张更清晰的图。")], state=_error_state())
        session.recognized = items
        session.raw_text = raw_text
        session.vision_model = model_name
        catalog = []
        for index, item in enumerate(items, start=1):
            stem = " ".join(str(item.get("stem") or "").split())
            catalog.append(
                {
                    "source_index": index,
                    "paper_no": item.get("paper_no"),
                    "question_type_name": item.get("question_type_name"),
                    "correct_answer": item.get("correct_answer"),
                    "stem_preview": stem[:400],
                    "warnings": item.get("warnings") or [],
                }
            )
        payload = json.dumps({"count": len(catalog), "items": catalog}, ensure_ascii=False)
        from agentscope.message import ToolResultState

        return ToolChunk(content=[TextBlock(text=payload)], state=ToolResultState.SUCCESS)


class _ImportTool(ToolBase):
    name = "import_wrong_questions"
    description = (
        "按错题入库协议提交要录入的题目。调用后系统会暂停，把正确答案展示给用户核对；"
        "用户确认前题目不会入库。不要在调用后声称已经录入。"
    )
    input_schema = {
        "type": "object",
        "properties": {
            "items": {
                "type": "array",
                "description": "要录入的题目。每项必须带 recognize_questions 返回的 source_index。",
                "items": {
                    "type": "object",
                    "properties": {
                        "source_index": {"type": "integer", "minimum": 1},
                        "correct_answer": {
                            "type": "array",
                            "description": "正确答案数组。单选如 [\"B\"]，多空按空序。看不清则 []。",
                        },
                        "question_type_name": {"type": "string"},
                        "knowledge_tag_names": {"type": "array", "items": {"type": "string"}},
                        "difficulty": {"type": ["integer", "null"]},
                        "source": {"type": ["string", "null"]},
                        "note": {"type": ["string", "null"]},
                    },
                    "required": ["source_index", "correct_answer", "question_type_name"],
                },
            }
        },
        "required": ["items"],
    }
    is_concurrency_safe = False
    is_read_only = False
    is_external_tool = True

    async def check_permissions(self, tool_input: dict[str, Any], context: Any) -> Any:
        from agentscope.permission import PermissionBehavior, PermissionDecision

        del tool_input, context
        return PermissionDecision(behavior=PermissionBehavior.ALLOW, message="交给用户核对后再入库")


def _error_state() -> Any:
    from agentscope.message import ToolResultState

    return ToolResultState.ERROR


def _ensure_agent(session: EntrySession) -> None:
    if session.agent is not None:
        return
    if not settings.deepseek_api_key.strip():
        raise EntryChatError(503, "未配置 DEEPSEEK_API_KEY，对话录入不可用")
    from agentscope.agent import Agent, ReActConfig
    from agentscope.credential import DeepSeekCredential
    from agentscope.model import DeepSeekChatModel
    from agentscope.tool import Toolkit

    model = DeepSeekChatModel(
        credential=DeepSeekCredential(
            api_key=settings.deepseek_api_key,
            base_url=(settings.deepseek_base_url or "https://api.deepseek.com").rstrip("/"),
        ),
        model=settings.deepseek_model,
        stream=True,
        parameters=DeepSeekChatModel.Parameters(temperature=0.2, max_tokens=4096, thinking_enable=False),
        client_kwargs={"timeout": 120},
    )
    session.agent = Agent(
        name="录入助手",
        system_prompt=SYSTEM_PROMPT,
        model=model,
        toolkit=Toolkit(tools=[_RecognizeTool(), _ImportTool()]),
        react_config=ReActConfig(max_iters=8),
    )


def _message_text(message: Any) -> str:
    if message is None:
        return ""
    content = getattr(message, "content", "")
    if isinstance(content, str):
        return content.strip()
    parts: list[str] = []
    for block in content or []:
        if getattr(block, "type", None) == "text":
            parts.append(getattr(block, "text", "") or "")
    return "".join(parts).strip()


async def _consume(agent: Any, incoming: Any) -> tuple[str, Any]:
    """跑完一轮回复。识别工具若被权限系统拦住，自动放行；导入则停住交给页面。"""
    from agentscope.event import (
        ConfirmResult,
        RequireExternalExecutionEvent,
        RequireUserConfirmEvent,
        TextBlockDeltaEvent,
        UserConfirmResultEvent,
    )
    from agentscope.message import Msg

    chunks: list[str] = []
    current = incoming
    for _ in range(4):
        pending = None
        confirm = None
        final_text = ""
        async for event in agent.reply_stream(current):
            if isinstance(event, TextBlockDeltaEvent):
                chunks.append(event.delta or "")
            elif isinstance(event, RequireExternalExecutionEvent):
                pending = event
            elif isinstance(event, RequireUserConfirmEvent):
                confirm = event
            elif isinstance(event, Msg):
                final_text = _message_text(event)
        if confirm is not None and pending is None:
            current = UserConfirmResultEvent(
                reply_id=confirm.reply_id,
                confirm_results=[
                    ConfirmResult(confirmed=True, tool_call=call, rules=[])
                    for call in confirm.tool_calls
                ],
            )
            continue
        text = "".join(chunks).strip() or final_text
        return text, pending
    return "".join(chunks).strip(), None


def _result_event(pending: Any, text: str, *, ok: bool) -> Any:
    from agentscope.event import ExternalExecutionResultEvent
    from agentscope.message import TextBlock, ToolCallBlock, ToolResultBlock, ToolResultState

    results = []
    import_seen = False
    for call in pending.tool_calls:
        if not isinstance(call, ToolCallBlock):
            continue
        if call.name == "import_wrong_questions" and not import_seen and ok:
            state = ToolResultState.SUCCESS
            body = text
            import_seen = True
        elif call.name == "import_wrong_questions" and not import_seen:
            state = ToolResultState.ERROR
            body = text
            import_seen = True
        else:
            state = ToolResultState.ERROR
            body = "这一轮只处理一批导入。"
        results.append(
            ToolResultBlock(
                id=call.id,
                name=call.name,
                output=[TextBlock(text=body)],
                state=state,
            )
        )
    return ExternalExecutionResultEvent(reply_id=pending.reply_id, execution_results=results)


def _parse_import_input(pending: Any) -> Any:
    for call in pending.tool_calls:
        if call.name != "import_wrong_questions":
            continue
        try:
            payload = json.loads(call.input or "{}")
        except json.JSONDecodeError:
            return None
        if isinstance(payload, dict):
            return payload.get("items")
        return payload
    return None


async def _settle(session: EntrySession, incoming: Any, db: Session) -> tuple[str, bool]:
    """跑到助手说出最终话，或停在待核对的导入上。返回 (回复, 是否在等待核对)。"""
    from agentscope.event import UserInterruptEvent

    texts: list[str] = []
    current = incoming
    last_pending = None
    for _ in range(MAX_SETTLE_ROUNDS):
        reply, pending = await _consume(session.agent, current)
        if reply:
            texts.append(reply)
        if pending is None:
            session.pending = None
            session.preview = []
            return "\n".join(part for part in texts if part).strip(), False
        last_pending = pending
        items, error = materialize_import(_parse_import_input(pending), session.recognized, db)
        if error:
            current = _result_event(pending, error, ok=False)
            continue
        await _fill_missing_tags(db, items)
        session.pending = pending
        session.preview = items
        return "\n".join(part for part in texts if part).strip(), True
    if last_pending is not None:
        await _consume(session.agent, UserInterruptEvent(reply_id=last_pending.reply_id))
    session.pending = None
    session.preview = []
    return "这轮没能整理成可核对的题目。可以再说一次，或重新上传截图。", False


def _turn_from(session: EntrySession, reply: str, *, waiting: bool, imported: list[int] | None = None) -> EntryTurn:
    ids = imported or []
    fallback = "题目都在确认栏里。勾选要录入的题，并核对正确答案。"
    if waiting and not reply:
        reply = fallback
    if not waiting and not reply and ids:
        reply = "已录入 " + "、".join(f"#{item_id}" for item_id in ids)
    return EntryTurn(
        session_id=session.session_id,
        reply=reply or "我在。上传题目截图后，题目会出现在确认栏，你再勾选要录入的。",
        phase="review" if waiting else "chat",
        image_urls=[image.url for image in session.images],
        items=list(session.preview) if waiting else [],
        imported_count=len(ids),
        imported_ids=ids,
    )


async def handle_user_turn(
    *,
    session_id: str | None,
    user_id: int,
    text: str,
    images: list[tuple[str, bytes]],
    db: Session,
) -> EntryTurn:
    from agentscope.message import UserMsg

    session = _session_for(session_id, user_id)
    async with session.lock:
        if len(session.images) + len(images) > MAX_IMAGES:
            raise EntryChatError(422, f"一次对话最多 {MAX_IMAGES} 张图片")
        new_images = _save_images(images) if images else []
        session.images.extend(new_images)
        if not text.strip() and not new_images:
            raise EntryChatError(422, "请上传图片，或写一句要修改的内容")
        _ensure_agent(session)
        token = _turn.set(TurnCtx(session=session, db=db))
        try:
            note = ""
            if new_images:
                note = f"用户这次新上传了 {len(new_images)} 张图片，当前共 {len(session.images)} 张。请重新识别。"
            said = text.strip() or "（用户没有额外说明）"
            if session.pending is not None:
                feedback = "用户还没有确认录入。"
                if note:
                    feedback += note
                feedback += f"用户补充：{said}。请按这个修改后重新调用 import_wrong_questions。"
                incoming = _result_event(session.pending, feedback, ok=False)
                session.pending = None
                session.preview = []
            else:
                incoming = UserMsg(name="user", content="\n".join(part for part in (note, said) if part))
            reply, waiting = await _settle(session, incoming, db)
            record_ai_usage(feature="entry_chat", model=settings.deepseek_model, ok=True)
            return _turn_from(session, reply, waiting=waiting)
        except EntryChatError:
            raise
        except Exception as exc:
            record_ai_usage(feature="entry_chat", model=settings.deepseek_model, ok=False)
            logger.exception("对话录入失败")
            session.agent = None
            session.pending = None
            session.preview = []
            raise EntryChatError(502, f"对话失败：{exc}") from exc
        finally:
            _turn.reset(token)


async def confirm_pending(
    *,
    session_id: str,
    user_id: int,
    items: list[schemas.AiExtractDraftItem],
    db: Session,
    actor: Any,
    background_tasks: BackgroundTasks,
) -> EntryTurn:
    session = _session_for(session_id, user_id)
    async with session.lock:
        if session.pending is None or session.agent is None:
            raise EntryChatError(409, "当前没有待核对的题目，请先上传题目截图")
        try:
            payloads = drafts_to_creates(
                items,
                trace_id=session.session_id,
                raw_text=session.raw_text,
                image_urls=[image.url for image in session.images],
                model_name=session.vision_model,
                via="chat",
                ingest_source=models.IngestSource.chat,
            )
        except ImportRejected as exc:
            raise EntryChatError(422, exc.detail) from exc
        created = crud.create_wrong_questions_batch(db, payloads, created_by=actor.id)
        ids = [question.id for question in created]
        crud.write_activity_log(
            db,
            actor=actor,
            action="question.create",
            resource_type="wrong_question",
            resource_id=ids[0] if ids else None,
            summary=f"{actor.username} 通过对话录入 {len(ids)} 道题目",
            extra={"ids": ids, "session_id": session.session_id},
            commit=True,
        )
        schedule_question_analysis(background_tasks, ids)
        token = _turn.set(TurnCtx(session=session, db=db))
        try:
            listed = "、".join(f"#{item_id}" for item_id in ids)
            notice = (
                f"录入成功，共 {len(ids)} 题，题号 {listed}。"
                "请用一句话告诉用户这些题号。不要再次调用 import_wrong_questions。"
            )
            incoming = _result_event(session.pending, notice, ok=True)
            session.pending = None
            session.preview = []
            reply, waiting = await _settle(session, incoming, db)
            record_ai_usage(feature="entry_chat", model=settings.deepseek_model, ok=True)
            if waiting:
                from agentscope.event import UserInterruptEvent

                pending = session.pending
                await _consume(session.agent, UserInterruptEvent(reply_id=pending.reply_id))
                session.pending = None
                session.preview = []
                waiting = False
                if not reply:
                    reply = f"已录入 {listed}"
            return _turn_from(session, reply, waiting=waiting, imported=ids)
        except Exception:
            record_ai_usage(feature="entry_chat", model=settings.deepseek_model, ok=False)
            logger.exception("对话录入确认后的回复失败")
            session.agent = None
            session.pending = None
            session.preview = []
            return _turn_from(session, f"已录入 {listed}", waiting=False, imported=ids)
        finally:
            _turn.reset(token)
