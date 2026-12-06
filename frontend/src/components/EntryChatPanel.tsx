import { PaperClipOutlined } from "@ant-design/icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Input, Select, message } from "antd";
import axios from "axios";
import { useNavigate } from "react-router-dom";
import {
  confirmEntryChat,
  resolveMediaUrl,
  sendEntryChat,
  type EntryChatItem,
} from "../api";
import type { KnowledgeTag, QuestionType } from "../types";
import AnswerSlotsInput from "./AnswerSlotsInput";
import { answersHaveContent, compactAnswers } from "../utils/answerSlots";
import { buildKnowledgeTagSelectOptions } from "../utils/knowledgeTags";
import { listToLines } from "../utils/optionLines";
import { buildQuestionTypeSelectOptions } from "../utils/questionTypes";

const MAX_IMAGES = 5;

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  images?: string[];
};

type PickedImage = { id: string; file: File };

function getApiErrorMessage(error: unknown): string | null {
  if (axios.isAxiosError(error)) {
    if (error.response?.status === 401) return "登录已失效，请重新登录后再录入";
    const detail = error.response?.data?.detail;
    if (typeof detail === "string" && detail.trim()) return detail;
  }
  return null;
}

function makeImageId(file: File) {
  return `${file.name}-${file.size}-${file.lastModified}-${Math.random().toString(16).slice(2)}`;
}

function needsAttention(item: EntryChatItem) {
  return (
    !item.question_type_id ||
    !item.knowledge_tag_ids?.length ||
    !answersHaveContent(item.correct_answer) ||
    Boolean(item.warnings?.length)
  );
}

export default function EntryChatPanel({
  active,
  questionTypes,
  knowledgeTags,
}: {
  active: boolean;
  questionTypes: QuestionType[];
  knowledgeTags: KnowledgeTag[];
}) {
  const navigate = useNavigate();
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [items, setItems] = useState<EntryChatItem[]>([]);
  const [imageUrls, setImageUrls] = useState<string[]>([]);
  const [files, setFiles] = useState<PickedImage[]>([]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const filesRef = useRef(files);
  filesRef.current = files;
  const typeMap = useMemo(() => new Map(questionTypes.map((item) => [item.id, item.name])), [questionTypes]);
  const typeOptions = useMemo(() => buildQuestionTypeSelectOptions(questionTypes), [questionTypes]);
  const tagOptions = useMemo(() => buildKnowledgeTagSelectOptions(knowledgeTags), [knowledgeTags]);

  const previews = useMemo(
    () => files.map((item) => ({ id: item.id, url: URL.createObjectURL(item.file) })),
    [files],
  );

  useEffect(() => {
    return () => {
      previews.forEach((item) => URL.revokeObjectURL(item.url));
    };
  }, [previews]);

  useEffect(() => {
    const node = logRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [messages, sending, items.length]);

  const addFiles = useCallback((incoming: File[]) => {
    const images = incoming.filter((file) => file.type.startsWith("image/"));
    if (!images.length) {
      message.warning("请选择图片（JPG / PNG / WebP / GIF）");
      return;
    }
    const room = MAX_IMAGES - filesRef.current.length;
    if (room <= 0) {
      message.warning(`最多 ${MAX_IMAGES} 张`);
      return;
    }
    if (images.length > room) message.warning(`最多 ${MAX_IMAGES} 张，已加入 ${room} 张`);
    setFiles((prev) => [
      ...prev,
      ...images.slice(0, room).map((file) => ({ id: makeImageId(file), file })),
    ]);
  }, []);

  useEffect(() => {
    if (!active) return;
    function onPaste(event: ClipboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.isContentEditable)) return;
      const pasted = event.clipboardData?.files;
      if (!pasted?.length) return;
      const images = Array.from(pasted).filter((file) => file.type.startsWith("image/"));
      if (!images.length) return;
      event.preventDefault();
      addFiles(images);
    }
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [active, addFiles]);

  function updateItem(localId: string, patch: Partial<EntryChatItem>) {
    setItems((prev) => prev.map((item) => (item.local_id === localId ? { ...item, ...patch } : item)));
  }

  function resetChat() {
    setSessionId(null);
    setMessages([]);
    setItems([]);
    setImageUrls([]);
    setFiles([]);
    setText("");
  }

  async function onSend() {
    const said = text.trim();
    if (!said && !files.length) {
      message.warning("先写一句，或上传题目截图");
      return;
    }
    const outgoing = files.map((item) => item.file);
    const localImages = outgoing.map((file) => URL.createObjectURL(file));
    const userText = said || (outgoing.length ? "（上传了题目图片）" : "");
    const userId = `u-${Date.now()}`;
    setMessages((prev) => [...prev, { id: userId, role: "user", text: userText, images: localImages }]);
    setText("");
    setFiles([]);
    setSending(true);
    try {
      const result = await sendEntryChat({ sessionId, text: said, files: outgoing });
      setSessionId(result.session_id);
      setImageUrls(result.image_urls || []);
      setItems(result.phase === "review" ? result.items : []);
      setMessages((prev) => [...prev, { id: `a-${Date.now()}`, role: "assistant", text: result.reply }]);
    } catch (error) {
      const detail = getApiErrorMessage(error);
      if (axios.isAxiosError(error) && error.response?.status === 404) {
        setSessionId(null);
        setItems([]);
      }
      localImages.forEach((url) => URL.revokeObjectURL(url));
      setText(said);
      setFiles(outgoing.map((file) => ({ id: makeImageId(file), file })));
      setMessages((prev) => [
        ...prev.filter((item) => item.id !== userId),
        { id: `a-${Date.now()}`, role: "assistant", text: detail || "这轮没有完成，请再说一次。" },
      ]);
    } finally {
      setSending(false);
    }
  }

  async function onConfirm() {
    if (!sessionId) return;
    const selected = items.filter((item) => item.selected !== false);
    if (!selected.length) {
      message.warning("请至少留下一道题");
      return;
    }
    const incomplete = selected.filter(
      (item) => !item.question_type_id || !item.knowledge_tag_ids?.length || !answersHaveContent(item.correct_answer),
    );
    if (incomplete.length) {
      message.warning(`还有 ${incomplete.length} 题缺少题型、知识点或正确答案`);
      return;
    }
    setConfirming(true);
    try {
      const result = await confirmEntryChat(
        sessionId,
        items.map((item) => ({ ...item, correct_answer: compactAnswers(item.correct_answer || []) })),
      );
      setItems([]);
      setMessages((prev) => [...prev, { id: `a-${Date.now()}`, role: "assistant", text: result.reply }]);
      const to = result.imported_ids.length === 1 ? `/wrong-questions?id=${result.imported_ids[0]}` : "/wrong-questions";
      message.success({
        content: (
          <span className="entry-toast">
            {`已录入 ${result.imported_count} 题`}
            <button type="button" className="list-action" onClick={() => navigate(to)}>
              去查看
            </button>
          </span>
        ),
        duration: 6,
      });
    } catch (error) {
      message.error(getApiErrorMessage(error) || "录入失败");
    } finally {
      setConfirming(false);
    }
  }

  const selectedCount = items.filter((item) => item.selected !== false).length;
  const allSelected = items.length > 0 && selectedCount === items.length;
  const media = imageUrls.map(resolveMediaUrl);

  function setAllSelected(selected: boolean) {
    setItems((prev) => prev.map((item) => ({ ...item, selected })));
  }

  function questionTitle(item: EntryChatItem, index: number) {
    return item.paper_no ? `第 ${item.paper_no} 题` : `第 ${index + 1} 题`;
  }

  function focusQuestion(localId: string) {
    document.querySelector(`[data-entry-q="${CSS.escape(localId)}"]`)?.scrollIntoView({ block: "nearest" });
  }

  return (
    <div
      className={`entry-chat${dragOver ? " is-over" : ""}`}
      onDragOver={(event) => {
        event.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragOver(false);
        addFiles(Array.from(event.dataTransfer.files || []));
      }}
    >
      <div className="entry-chat-log" ref={logRef}>
        {messages.length === 0 ? (
          <div className="entry-empty">
            上传题目截图。识别出的题目会列在确认栏，勾选要录入的题，核对答案后再入库。
          </div>
        ) : (
          messages.map((item) => (
            <div key={item.id} className={`entry-chat-bubble is-${item.role}`}>
              {item.text}
              {item.images?.length ? (
                <div className="entry-chat-bubble-images">
                  {item.images.map((url) => (
                    <img key={url} src={url} alt="" />
                  ))}
                </div>
              ) : null}
            </div>
          ))
        )}
        {sending ? <div className="entry-chat-bubble is-assistant">正在看图，并整理要录入的题目…</div> : null}
      </div>

      {items.length ? (
        <div className="entry-chat-review">
          <p className="entry-hint">核对正确答案，不对就直接改。要录入哪几题，在下面的确认栏里勾选。</p>
          <div className="entry-review-list">
            {items.map((item, index) => {
              const typeName = (item.question_type_id && typeMap.get(item.question_type_id)) || item.question_type_name || "";
              const title = questionTitle(item, index);
              const picked = item.selected !== false;
              return (
                <article
                  key={item.local_id}
                  data-entry-q={item.local_id}
                  className={`entry-qcard${needsAttention(item) ? " is-warn" : ""}${picked ? "" : " is-off"}`}
                >
                  <div className="entry-qcard-head">
                    <span className="entry-qcard-title">{title}</span>
                  </div>
                  {item.warnings?.length ? <div className="entry-qcard-warn">{item.warnings.join("；")}</div> : null}
                  <div className="entry-qcard-form">
                    <Input.TextArea
                      rows={4}
                      value={item.stem}
                      onChange={(event) => updateItem(item.local_id, { stem: event.target.value })}
                    />
                    {item.options?.length ? <pre className="entry-chat-options">{listToLines(item.options)}</pre> : null}
                    <AnswerSlotsInput
                      typeName={typeName}
                      stem={item.stem}
                      options={item.options}
                      value={item.correct_answer}
                      onChange={(value) => updateItem(item.local_id, { correct_answer: value })}
                    />
                    <div className="entry-chat-fields">
                      <Select
                        placeholder="题型"
                        showSearch
                        optionFilterProp="label"
                        options={typeOptions}
                        value={item.question_type_id ?? undefined}
                        onChange={(value: number) =>
                          updateItem(item.local_id, {
                            question_type_id: value,
                            question_type_name: typeMap.get(value) || item.question_type_name,
                          })
                        }
                      />
                      <Select
                        mode="multiple"
                        placeholder="知识点"
                        showSearch
                        optionFilterProp="label"
                        options={tagOptions}
                        value={item.knowledge_tag_ids}
                        onChange={(value: number[]) => updateItem(item.local_id, { knowledge_tag_ids: value })}
                      />
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
          {media.length ? (
            <div className="entry-chat-sources">
              {media.map((url) => (
                <img key={url} src={url} alt="" />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {items.length ? (
        <div className="entry-chat-confirm">
          <div className="entry-chat-picks" role="group" aria-label="选择要录入的题目">
            <button
              type="button"
              className={`entry-chat-pick is-all${allSelected ? " is-on" : ""}`}
              aria-pressed={allSelected}
              disabled={sending || confirming}
              onClick={() => setAllSelected(!allSelected)}
            >
              全选
            </button>
            {items.map((item, index) => {
              const picked = item.selected !== false;
              return (
                <button
                  key={item.local_id}
                  type="button"
                  className={`entry-chat-pick${picked ? " is-on" : ""}`}
                  aria-pressed={picked}
                  title={item.stem}
                  disabled={sending || confirming}
                  onClick={() => {
                    updateItem(item.local_id, { selected: !picked });
                    focusQuestion(item.local_id);
                  }}
                >
                  {questionTitle(item, index)}
                </button>
              );
            })}
          </div>
          <div className="entry-chat-confirm-row">
            <div className="entry-chat-confirm-meta">
              已选 <strong>{selectedCount}</strong> / {items.length} 题。核对答案后再录入。
            </div>
            <Button
              type="primary"
              size="large"
              loading={confirming}
              disabled={!selectedCount || sending}
              onClick={() => onConfirm()}
            >
              确认录入 {selectedCount} 题
            </Button>
          </div>
        </div>
      ) : null}

      <div className="entry-chat-compose">
        {previews.length ? (
          <div className="entry-thumbs">
            {previews.map((item) => (
              <div key={item.id} className="entry-thumb">
                <img src={item.url} alt="" />
                <button
                  type="button"
                  className="entry-thumb-remove"
                  aria-label="移除图片"
                  onClick={() => setFiles((prev) => prev.filter((file) => file.id !== item.id))}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        ) : null}
        <div className="entry-chat-compose-row">
          <button
            type="button"
            className="entry-chat-attach"
            aria-label="添加图片"
            title="添加图片"
            disabled={sending || confirming}
            onClick={() => fileInputRef.current?.click()}
          >
            <PaperClipOutlined />
          </button>
          <Input.TextArea
            value={text}
            autoSize={{ minRows: 1, maxRows: 4 }}
            placeholder={items.length ? "例如：第 2 题答案改成 C" : "补充说明，或直接上传截图"}
            disabled={sending || confirming}
            onChange={(event) => setText(event.target.value)}
            onPressEnter={(event) => {
              if (event.shiftKey) return;
              event.preventDefault();
              if (!sending && !confirming) void onSend();
            }}
          />
          <Button type={items.length ? "default" : "primary"} loading={sending} disabled={confirming} onClick={() => onSend()}>
            发送
          </Button>
        </div>
        <div className="entry-chat-compose-meta">
          <span>Enter 发送，Shift + Enter 换行。最多 {MAX_IMAGES} 张。</span>
          {sessionId ? (
            <button type="button" className="list-action" onClick={resetChat}>
              重新开始
            </button>
          ) : null}
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          multiple
          hidden
          onChange={(event) => {
            addFiles(Array.from(event.target.files || []));
            event.target.value = "";
          }}
        />
      </div>
    </div>
  );
}
