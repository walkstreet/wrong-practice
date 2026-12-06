import { useEffect, useState } from "react";
import { Button, ConfigProvider, Form, message } from "antd";
import axios from "axios";
import { useNavigate } from "react-router-dom";
import {
  createWrongQuestion,
  listKnowledgeTags,
  listQuestionTypes,
  suggestKnowledgeTags,
} from "../api";
import type { AnswerItem, KnowledgeTag, QuestionType, ReviewStatus } from "../types";
import WrongQuestionFormFields from "../components/WrongQuestionFormFields";
import { ENTRY_MODE_LABELS } from "../utils/labels";
import EntryChatPanel from "../components/EntryChatPanel";
import { linesToOptions } from "../utils/optionLines";
import { compactAnswers } from "../utils/answerSlots";

const ENTRY_THEME = {
  token: {
    colorPrimary: "#7c5cfc",
    colorBorder: "#e4dcf4",
    colorPrimaryHover: "#6b4ef0",
    borderRadius: 10,
    controlHeight: 36,
  },
};


interface FormValues {
  stem: string;
  options_lines: string;
  correct_answer: AnswerItem[];
  question_type_id: number;
  knowledge_tag_ids: number[];
  difficulty?: number | null;
  source?: string;
  note?: string;
  review_status: ReviewStatus;
}

function joinWarnings(warnings?: string[] | string | null): string {
  if (!warnings) return "";
  if (typeof warnings === "string") return warnings.trim();
  return warnings.filter((w) => typeof w === "string" && w.trim()).join("；");
}

function getApiErrorMessage(error: unknown): string | null {
  if (axios.isAxiosError(error)) {
    if (error.response?.status === 401) return "登录已失效，请重新登录后再试";
    if (error.response?.status === 403) return "权限不足";
    const detail = error.response?.data?.detail;
    if (typeof detail === "string" && detail.trim()) return detail;
    if (Array.isArray(detail) && detail.length) {
      try {
        return JSON.stringify(detail);
      } catch {
        return "请求校验失败";
      }
    }
  }
  return null;
}

type EntryMode = keyof typeof ENTRY_MODE_LABELS;

function SavedToast({ text, onView }: { text: string; onView: () => void }) {
  return (
    <span className="entry-toast">
      {text}
      <button type="button" className="list-action" onClick={onView}>
        去查看
      </button>
    </span>
  );
}

function ManualEntryForm({
  questionTypes,
  knowledgeTags,
}: {
  questionTypes: QuestionType[];
  knowledgeTags: KnowledgeTag[];
}) {
  const navigate = useNavigate();
  const [form] = Form.useForm<FormValues>();
  const [submitting, setSubmitting] = useState(false);
  const [suggestingTags, setSuggestingTags] = useState(false);

  async function onSuggestKnowledgeTags() {
    const stem = String(form.getFieldValue("stem") || "").trim();
    if (!stem) {
      message.warning("请先填写题干，再让 AI 推荐知识点");
      return;
    }
    const questionTypeId = form.getFieldValue("question_type_id") as number | undefined;
    const questionTypeName = questionTypes.find((t) => t.id === questionTypeId)?.name || null;
    setSuggestingTags(true);
    try {
      const result = await suggestKnowledgeTags({
        stem,
        options: linesToOptions(form.getFieldValue("options_lines")),
        correct_answer: form.getFieldValue("correct_answer") || [],
        question_type_name: questionTypeName,
        note: form.getFieldValue("note") || null,
      });
      if (!result.knowledge_tag_ids.length) {
        message.warning(joinWarnings(result.warnings) || "未能推荐知识点，请手动选择");
        return;
      }
      form.setFieldsValue({ knowledge_tag_ids: result.knowledge_tag_ids });
      const names = result.items.map((item) => item.name).join("、");
      message.success(`已推荐：${names}`);
      if (result.warnings?.length) {
        message.info(joinWarnings(result.warnings));
      }
    } catch (error) {
      message.error(getApiErrorMessage(error) || "知识点推荐失败");
    } finally {
      setSuggestingTags(false);
    }
  }

  async function onFinish(values: FormValues) {
    const options = linesToOptions(values.options_lines);
    const correct_answer = compactAnswers(values.correct_answer || []);

    setSubmitting(true);
    try {
      const created = await createWrongQuestion({
        stem: values.stem.trim(),
        options,
        correct_answer,
        question_type_id: values.question_type_id,
        knowledge_tag_ids: values.knowledge_tag_ids,
        difficulty: values.difficulty ?? null,
        source: values.source?.trim() || null,
        note: values.note?.trim() || null,
        review_status: values.review_status,
      });
      message.success({
        content: (
          <SavedToast
            text={`保存成功，题目 #${created.id}，正在生成解析`}
            onView={() => navigate(`/wrong-questions?id=${created.id}`)}
          />
        ),
        duration: 6,
      });
      form.resetFields();
      form.setFieldsValue({ review_status: "not_reviewed", knowledge_tag_ids: [] });
    } catch (error) {
      message.error(getApiErrorMessage(error) || "提交失败，请检查必填项");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <div className="entry-body">
        <Form<FormValues>
          form={form}
          layout="vertical"
          initialValues={{
            review_status: "not_reviewed" as ReviewStatus,
            knowledge_tag_ids: [],
          }}
          onFinish={onFinish}
        >
          <WrongQuestionFormFields
            questionTypes={questionTypes}
            knowledgeTags={knowledgeTags}
            suggestingTags={suggestingTags}
            onSuggest={() => {
              onSuggestKnowledgeTags().catch(() => undefined);
            }}
          />
        </Form>
      </div>
      <div className="entry-bar">
        <div className="entry-bar-meta">新题默认未复习，可在更多信息里改。</div>
        <div className="entry-bar-actions">
          <Button
            onClick={() => {
              form.resetFields();
              form.setFieldsValue({ review_status: "not_reviewed", knowledge_tag_ids: [] });
            }}
          >
            清空表单
          </Button>
          <Button type="primary" loading={submitting} onClick={() => form.submit()}>
            提交保存
          </Button>
        </div>
      </div>
    </>
  );
}

export default function QuestionEntryPage() {
  const [mode, setMode] = useState<EntryMode>("chat");
  const [questionTypes, setQuestionTypes] = useState<QuestionType[]>([]);
  const [knowledgeTags, setKnowledgeTags] = useState<KnowledgeTag[]>([]);

  useEffect(() => {
    Promise.all([listQuestionTypes(), listKnowledgeTags()])
      .then(([types, tags]) => {
        setQuestionTypes(types);
        setKnowledgeTags(tags);
      })
      .catch(() => message.error("加载题型与知识点失败"));
  }, []);

  return (
    <ConfigProvider theme={ENTRY_THEME}>
      <div className="entry-panel">
        <div className="entry-head">
          <div className="list-filter-pills" role="radiogroup" aria-label="录入方式">
            {(Object.keys(ENTRY_MODE_LABELS) as EntryMode[]).map((key) => {
              const active = mode === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`list-filter-pill${active ? " is-active" : ""}`}
                  onClick={() => setMode(key)}
                >
                  {ENTRY_MODE_LABELS[key]}
                </button>
              );
            })}
          </div>
        </div>
        <div hidden={mode !== "chat"}>
          <EntryChatPanel
            active={mode === "chat"}
            questionTypes={questionTypes}
            knowledgeTags={knowledgeTags}
          />
        </div>
        <div hidden={mode !== "manual"}>
          <ManualEntryForm questionTypes={questionTypes} knowledgeTags={knowledgeTags} />
        </div>
      </div>
    </ConfigProvider>
  );
}
