from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.config import settings
from app.database import SessionLocal
from app.models import KnowledgeTag, QuestionType, User, UserRole, WrongQuestion
from app.routers.admin_activity import router as admin_activity_router
from app.routers.admin_assignments import router as admin_assignments_router
from app.routers.admin_groups import router as admin_groups_router
from app.routers.admin_organizations import router as admin_organizations_router
from app.routers.admin_students import router as admin_students_router
from app.routers.admin_system import router as admin_system_router
from app.routers.admin_users import router as admin_users_router
from app.routers.auth import router as auth_router
from app.routers.health import router as health_router
from app.routers.me_assignments import router as me_assignments_router
from app.routers.practice import router as practice_router
from app.routers.taxonomy import router as taxonomy_router
from app.routers.web import router as web_router
from app.routers.wrong_questions import router as wrong_questions_router
from app.security import hash_password

_docs_enabled = settings.enable_docs
app = FastAPI(
    title="Wrong Question Service",
    version="0.1.0",
    docs_url="/docs" if _docs_enabled else None,
    redoc_url="/redoc" if _docs_enabled else None,
    openapi_url="/openapi.json" if _docs_enabled else None,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5174",
        "http://127.0.0.1:5174",
        "http://wrong.eduglow.top:5174",
        "http://wrong.eduglow.top",
        "https://wrong.eduglow.top",
    ],
    # 局域网 IP:5174，或 *.eduglow.top（任意端口 / http(s)）
    allow_origin_regex=r"^https?://((\d{1,3}\.){3}\d{1,3}|([a-zA-Z0-9-]+\.)*eduglow\.top)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

_uploads_dir = Path(__file__).resolve().parents[1] / "uploads"
_uploads_dir.mkdir(parents=True, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=str(_uploads_dir)), name="uploads")


def seed_data() -> None:
    # 中学英语错题题型体系：大类 + 标准题型名 + 录入说明 + 排序
    # 已有同名题型会更新描述/分类/排序，不会改 id，不影响已入库错题。
    question_types_seed = [
        # 听力
        ("听力理解", "听录音作答（选择/填空/判断）", "听力", 10),
        # 选择
        ("单项选择", "单题四选一，考查语法/词汇/搭配", "选择类", 20),
        # 语篇阅读
        ("完形填空", "短文多空选择，options 用二维数组按小题分组", "语篇阅读", 30),
        ("阅读理解", "短文后若干选择题，材料写入 stem，小题选项可用二维数组", "语篇阅读", 31),
        ("七选五", "阅读还原：从选项中选出合适句子填入空缺", "语篇阅读", 32),
        (
            "任务型阅读",
            "一篇短文 + Task 1 简答 + Task 2 续写等，必须存成一题；options 为空，correct_answer 按小题数组，最后一项为续写范文或要点",
            "语篇阅读",
            33,
        ),
        # 语言运用
        ("语法填空", "语篇多空填词；options 一般为 []，答案按空序数组", "语言运用", 40),
        ("短文改错", "找出并改正短文中的错误", "语言运用", 41),
        ("单词拼写", "根据中文/首字母写出单词", "语言运用", 42),
        # 表达与改写
        ("句型转换", "按要求改写句子（同义句、时态语态、感叹句等）", "表达与改写", 50),
        ("完成句子", "根据提示完成句子/填入正确形式", "表达与改写", 51),
        ("翻译", "中英互译（词组/句子/段落）", "表达与改写", 52),
        ("书面表达", "应用文/续写/概要等写作题", "表达与改写", 53),
        # 2027 上海新中考笔试样卷。长篇完形仍用「完形填空」。
        (
            "上海新中考语篇语法选择",
            "一篇短文多空四选一，考语法。options 用二维数组按空分组，correct_answer 按空序填字母",
            "上海新中考",
            60,
        ),
        (
            "上海新中考选词填空",
            "两组五选四。每组词库写在对应短文前，options 留空，correct_answer 按空序填写词库中的词",
            "上海新中考",
            61,
        ),
        (
            "上海新中考词性转换",
            "一篇短文多空。括号里的原词留在题干，options 留空，correct_answer 按空序只写变形后的词",
            "上海新中考",
            62,
        ),
        (
            "上海新中考句式表达",
            "一段对话，按中文提示补全句子。中文提示留在题干，options 留空，correct_answer 按句填写；同一句多种说法用数组",
            "上海新中考",
            63,
        ),
        (
            "上海新中考非连续性文本",
            "海报、通知或图表后若干选择题。材料写入 stem，options 用二维数组按小题分组，correct_answer 填字母",
            "上海新中考",
            64,
        ),
        (
            "上海新中考六选五",
            "短文还原，六个句子选五个。options 是同一行的六个句子，correct_answer 按空序填字母",
            "上海新中考",
            65,
        ),
        (
            "上海新中考回答问题",
            "一篇短文后五道简答加一题约 30 词微写作。options 留空，correct_answer 按问序，最后一项是范文或要点",
            "上海新中考",
            66,
        ),
        # 上海高考笔试。2025 年起听力并入机考，不在这套笔试题型里。
        (
            "上海高考语法填空",
            "一篇短文多空。有提示词的空把原词留在题干，只做动词形式变化；没有提示词的空每空一个虚词。options 留空",
            "上海高考",
            70,
        ),
        (
            "上海高考十一选十",
            "11 个词选 10 个填入短文，每词只用一次。options 是 11 个词，correct_answer 按空序填字母",
            "上海高考",
            71,
        ),
        (
            "上海高考完形填空",
            "短文多空四选一。options 用二维数组按空分组，correct_answer 按空序填字母",
            "上海高考",
            72,
        ),
        (
            "上海高考阅读理解",
            "短文后若干选择题。材料写入 stem，options 用二维数组按小题分组，correct_answer 填字母",
            "上海高考",
            73,
        ),
        (
            "上海高考六选四",
            "短文还原，六个句子选四个。options 是六个句子，correct_answer 按空序填字母，有两句多余",
            "上海高考",
            74,
        ),
        (
            "上海高考概要写作",
            "阅读短文后用自己的话写 60 词以内的概要。options 留空，correct_answer 一项，写范文或要点",
            "上海高考",
            75,
        ),
        (
            "上海高考中译英",
            "若干中文句子译成英语，合成一题。中文句子写在题干，options 留空，correct_answer 按句填写",
            "上海高考",
            76,
        ),
        (
            "上海高考写作",
            "按情境写一篇 120 词左右的短文。options 留空，correct_answer 一项，写范文或要点",
            "上海高考",
            77,
        ),
    ]

    # 使用路径方式定义知识点，自动生成父子层级，重复执行不会重复插入。
    knowledge_tag_paths = [
        ("语法",),
        ("语法", "时态语态"),
        ("语法", "时态语态", "一般现在时"),
        ("语法", "时态语态", "一般过去时"),
        ("语法", "时态语态", "一般将来时"),
        ("语法", "时态语态", "现在进行时"),
        ("语法", "时态语态", "过去进行时"),
        ("语法", "时态语态", "现在完成时"),
        ("语法", "时态语态", "过去完成时"),
        ("语法", "时态语态", "被动语态"),
        ("语法", "非谓语动词"),
        ("语法", "非谓语动词", "不定式 to do"),
        ("语法", "非谓语动词", "动名词 doing"),
        ("语法", "非谓语动词", "分词 done/doing"),
        ("语法", "从句"),
        ("语法", "从句", "定语从句"),
        ("语法", "从句", "名词性从句"),
        ("语法", "从句", "状语从句"),
        ("语法", "虚拟语气"),
        ("语法", "主谓一致"),
        ("语法", "倒装"),
        ("语法", "强调句"),
        ("语法", "情态动词"),
        ("语法", "冠词"),
        ("语法", "代词"),
        ("语法", "介词"),
        ("语法", "连词"),
        ("语法", "形容词副词"),
        ("语法", "比较级最高级"),
        ("语法", "句子成分与句子结构"),
        ("词汇",),
        ("词汇", "词义辨析"),
        ("词汇", "近义词辨析"),
        ("词汇", "一词多义"),
        ("词汇", "词形变化"),
        ("词汇", "固定搭配"),
        ("词汇", "短语动词"),
        ("词汇", "高频词汇"),
        ("词汇", "学术词汇"),
        ("词汇", "熟词生义"),
        ("构词法",),
        ("构词法", "前缀"),
        ("构词法", "后缀"),
        ("构词法", "词根"),
        ("构词法", "合成词"),
        ("完形填空",),
        ("完形填空", "语境推断"),
        ("完形填空", "逻辑关系"),
        ("完形填空", "固定搭配"),
        ("完形填空", "词义辨析"),
        ("阅读理解",),
        ("阅读理解", "主旨大意"),
        ("阅读理解", "细节理解"),
        ("阅读理解", "推理判断"),
        ("阅读理解", "词义猜测"),
        ("阅读理解", "观点态度"),
        ("阅读理解", "篇章结构"),
        ("阅读理解", "任务型阅读"),
        ("写作",),
        ("写作", "句式多样性"),
        ("写作", "连接与衔接"),
        ("写作", "语法准确性"),
        ("写作", "词汇准确性"),
        ("写作", "审题与立意"),
        ("写作", "读后续写"),
        ("听力",),
        ("听力", "关键词捕捉"),
        ("听力", "同义替换识别"),
        ("听力", "数字时间地点"),
        ("听力", "主旨与意图"),
        ("翻译",),
        ("翻译", "时态转换"),
        ("翻译", "从句转换"),
        ("翻译", "固定表达"),
        ("翻译", "语序调整"),
    ]

    db = SessionLocal()
    try:
        # 题型幂等初始化 / 同步分类与排序
        existing_by_name = {item.name: item for item in db.query(QuestionType).all()}
        legacy_type_names = {
            "新中考语篇语法选择": "上海新中考语篇语法选择",
            "新中考选词填空": "上海新中考选词填空",
            "新中考词性转换": "上海新中考词性转换",
            "新中考句式表达": "上海新中考句式表达",
            "新中考非连续性文本": "上海新中考非连续性文本",
            "新中考六选五": "上海新中考六选五",
            "新中考回答问题": "上海新中考回答问题",
            "新中考首字母填空": "上海新中考首字母填空",
            "高考语法填空": "上海高考语法填空",
            "高考十一选十": "上海高考十一选十",
            "高考完形填空": "上海高考完形填空",
            "高考阅读理解": "上海高考阅读理解",
            "高考六选四": "上海高考六选四",
            "高考概要写作": "上海高考概要写作",
            "高考中译英": "上海高考中译英",
            "高考写作": "上海高考写作",
        }
        for old_name, new_name in legacy_type_names.items():
            old = existing_by_name.get(old_name)
            if old is None:
                continue
            new = existing_by_name.get(new_name)
            if new is None:
                old.name = new_name
                existing_by_name[new_name] = old
                del existing_by_name[old_name]
                continue
            old_count = db.query(WrongQuestion).filter(WrongQuestion.question_type_id == old.id).count()
            new_count = db.query(WrongQuestion).filter(WrongQuestion.question_type_id == new.id).count()
            if new_count and not old_count:
                db.delete(old)
                db.flush()
                del existing_by_name[old_name]
                continue
            if old_count and new_count:
                db.query(WrongQuestion).filter(WrongQuestion.question_type_id == old.id).update(
                    {WrongQuestion.question_type_id: new.id},
                    synchronize_session=False,
                )
                db.delete(old)
                db.flush()
                del existing_by_name[old_name]
                continue
            db.delete(new)
            db.flush()
            old.name = new_name
            del existing_by_name[old_name]
            existing_by_name[new_name] = old
        for stale_name in ("上海新中考首字母填空", "新中考首字母填空"):
            stale = existing_by_name.get(stale_name)
            if not stale:
                continue
            if stale.category == "新中考":
                stale.category = "上海新中考"
            if stale.status != "inactive":
                stale.status = "inactive"
        for type_name, type_desc, category, sort_order in question_types_seed:
            existing = existing_by_name.get(type_name)
            if existing:
                existing.description = type_desc
                existing.category = category
                existing.sort_order = sort_order
                if existing.status != "active":
                    existing.status = "active"
                continue
            db.add(
                QuestionType(
                    name=type_name,
                    description=type_desc,
                    category=category,
                    sort_order=sort_order,
                    status="active",
                )
            )

        db.flush()

        # 知识点幂等初始化（按 parent_id + name 去重）
        path_to_id: dict[tuple[str, ...], int] = {}
        existing_tags = db.query(KnowledgeTag).all()
        by_parent_and_name = {
            (item.parent_id, item.name): item for item in existing_tags
        }

        for path in knowledge_tag_paths:
            parent_id = None
            current_path: list[str] = []
            for node_name in path:
                current_path.append(node_name)
                current_tuple = tuple(current_path)

                if current_tuple in path_to_id:
                    parent_id = path_to_id[current_tuple]
                    continue

                key = (parent_id, node_name)
                tag = by_parent_and_name.get(key)
                if not tag:
                    tag = KnowledgeTag(name=node_name, parent_id=parent_id, status="active")
                    db.add(tag)
                    db.flush()
                    by_parent_and_name[key] = tag

                path_to_id[current_tuple] = tag.id
                parent_id = tag.id

        # 停用历史扁平根标签，避免与系统树（语法/时态语态…）重复干扰录入
        legacy_flat_roots = {"时态", "从句"}
        for tag in db.query(KnowledgeTag).filter(KnowledgeTag.parent_id.is_(None)).all():
            if tag.name in legacy_flat_roots and tag.status != "inactive":
                tag.status = "inactive"

        # 默认管理员账号（幂等）；超管不属于任何机构
        admin = db.query(User).filter(User.username == settings.admin_username).first()
        if not admin:
            db.add(
                User(
                    username=settings.admin_username,
                    password_hash=hash_password(settings.admin_password),
                    role=UserRole.superadmin,
                    is_active=True,
                    organization_id=None,
                )
            )
        else:
            admin.role = UserRole.superadmin
            admin.is_active = True
            admin.organization_id = None

        db.commit()
    finally:
        db.close()


@app.on_event("startup")
def on_startup() -> None:
    from app.db_schema import upgrade_schema_to_head

    upgrade_schema_to_head()
    seed_data()


app.include_router(health_router)
app.include_router(auth_router)
app.include_router(admin_users_router)
app.include_router(admin_organizations_router)
app.include_router(admin_activity_router)
app.include_router(admin_system_router)
app.include_router(admin_assignments_router)
app.include_router(admin_students_router)
app.include_router(admin_groups_router)
app.include_router(me_assignments_router)
app.include_router(web_router)
app.include_router(wrong_questions_router)
app.include_router(practice_router)
app.include_router(taxonomy_router)

