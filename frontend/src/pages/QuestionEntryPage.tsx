import { useEffect, useState } from "react";
import { ConfigProvider, message } from "antd";
import { listKnowledgeTags, listQuestionTypes } from "../api";
import type { KnowledgeTag, QuestionType } from "../types";
import EntryChatPanel from "../components/EntryChatPanel";

const ENTRY_THEME = {
  token: {
    colorPrimary: "#7c5cfc",
    colorBorder: "#e4dcf4",
    colorPrimaryHover: "#6b4ef0",
    borderRadius: 10,
    controlHeight: 36,
  },
};

export default function QuestionEntryPage() {
  const [questionTypes, setQuestionTypes] = useState<QuestionType[]>([]);
  const [knowledgeTags, setKnowledgeTags] = useState<KnowledgeTag[]>([]);

  useEffect(() => {
    Promise.all([listKnowledgeTags(), listQuestionTypes()])
      .then(([tags, types]) => {
        setKnowledgeTags(tags);
        setQuestionTypes(types);
      })
      .catch(() => message.error("加载题型与知识点失败"));
  }, []);

  return (
    <ConfigProvider theme={ENTRY_THEME}>
      <div className="entry-panel">
        <EntryChatPanel active questionTypes={questionTypes} knowledgeTags={knowledgeTags} />
      </div>
    </ConfigProvider>
  );
}
