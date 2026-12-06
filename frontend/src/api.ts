import axios from "axios";
import type {
  AdminUser,
  Assignment,
  AssignmentDetail,
  AssignmentSubmissionDetail,
  AssignmentSubmissionItem,
  KnowledgeTag,
  LearnerAssignmentDetail,
  LearnerAssignmentListItem,
  LearnerAssignmentReview,
  LearnerPracticeRecordDetail,
  LearnerPracticeRecordListResponse,
  PracticeRecordListResponse,
  QuestionType,
  SubmitAssignmentResult,
  UserAnswer,
  UserRole,
  ClaimRequestStatus,
  WrongQuestion,
  WrongQuestionAiAnalysisOut,
  WrongQuestionAccuracyStat,
  LearningWeaknessAnalysis,
  LearningWeaknessAnalysisListResponse,
  StudentPortrait,
  StudentRoster,
  StudentGroup,
  KnowledgeLesson,
  KnowledgeLessonQuiz,
  KnowledgeGradeResult,
  StudentKnowledgeLesson,
  Organization,
  WrongQuestionListResponse,
  QuestionPublicBatchResult,
  ActivityLogListResponse,
  AiUsageSummary,
  QuestionClaimListResponse,
  QuestionClaimRequest,
} from "./types";
import { clearAccessToken, getAccessToken, getTokenRemainingMs, setAccessToken, LOGIN_NOTICE_KEY } from "./auth";

/**
 * 默认走当前页面同源（空字符串），由 Vite server/preview 把 /api、/uploads 代理到后端。
 * 这样用域名（如 wrong.eduglow.top）访问时不会跨域打 :3001，也避免 CORS / 防火墙拦截。
 * 若需直连后端，可在 frontend/.env 设置 VITE_API_BASE_URL=http://host:3001
 */
const rawApiBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim();
const API_BASE_URL = rawApiBase ? rawApiBase.replace(/\/+$/, "") : "";

/** 剩余有效期低于该阈值则主动续期（默认 30 分钟）。 */
const REFRESH_WHEN_REMAINING_MS = 30 * 60 * 1000;

const client = axios.create({
  baseURL: API_BASE_URL,
  timeout: 10000,
});

let refreshPromise: Promise<string | null> | null = null;

async function refreshAccessToken(): Promise<string | null> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    const current = getAccessToken();
    if (!current) return null;
    try {
      const { data } = await axios.post<{ access_token: string }>(
        `${API_BASE_URL}/api/v1/auth/refresh`,
        {},
        {
          headers: { Authorization: `Bearer ${current}` },
          timeout: 10000,
        },
      );
      if (data?.access_token) {
        setAccessToken(data.access_token);
        return data.access_token;
      }
      return null;
    } catch {
      return null;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

client.interceptors.request.use(async (config) => {
  const url = String(config.url || "");
  const isAuthEndpoint = url.includes("/api/v1/auth/login") || url.includes("/api/v1/auth/refresh");
  let token = getAccessToken();

  // 用户有请求时，若 token 即将过期则先续期
  if (token && !isAuthEndpoint) {
    const remaining = getTokenRemainingMs(token);
    if (remaining > 0 && remaining < REFRESH_WHEN_REMAINING_MS) {
      const refreshed = await refreshAccessToken();
      if (refreshed) token = refreshed;
    }
  }

  if (token) {
    config.headers.set("Authorization", `Bearer ${token}`);
  }
  return config;
});

client.interceptors.response.use(
  (response) => response,
  (error) => {
    if (axios.isAxiosError(error) && error.response?.status === 401) {
      const url = String(error.config?.url || "");
      // 登录 / 续期接口本身的 401 不额外清 token（续期失败才清）
      if (url.includes("/api/v1/auth/login")) {
        return Promise.reject(error);
      }
      const detail = error.response?.data?.detail;
      if (typeof detail === "string" && detail.includes("停用")) {
        try {
          sessionStorage.setItem(LOGIN_NOTICE_KEY, detail);
        } catch {
          /* ignore */
        }
      }
      if (url.includes("/api/v1/auth/refresh")) {
        clearAccessToken();
        if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
          const next = `${window.location.pathname}${window.location.search}`;
          window.location.assign(`/login?next=${encodeURIComponent(next)}`);
        }
        return Promise.reject(error);
      }
      clearAccessToken();
      if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
        const next = `${window.location.pathname}${window.location.search}`;
        window.location.assign(`/login?next=${encodeURIComponent(next)}`);
      }
    }
    return Promise.reject(error);
  },
);

export interface LoginPayload {
  username: string;
  password: string;
}

export interface LoginResponse {
  access_token: string;
  token_type: string;
}

export async function login(payload: LoginPayload) {
  const { data } = await client.post<LoginResponse>("/api/v1/auth/login", payload);
  return data;
}

export interface MeResponse {
  id: number;
  username: string;
  display_name?: string | null;
  role: UserRole;
  is_active: boolean;
  avatar_url?: string | null;
  organization_id?: number | null;
  organization_name?: string | null;
  permissions: string[];
  can_view_question_bank?: boolean;
  bank_request_status?: ClaimRequestStatus | null;
}

export async function me() {
  const { data } = await client.get<MeResponse>("/api/v1/auth/me");
  return data;
}

export async function uploadAvatar(file: File) {
  const form = new FormData();
  form.append("file", file);
  const { data } = await client.post<MeResponse>("/api/v1/auth/avatar", form, {
    timeout: 30000,
  });
  return data;
}

export async function deleteAvatar() {
  const { data } = await client.delete<MeResponse>("/api/v1/auth/avatar");
  return data;
}

export async function updateProfile(payload: { display_name?: string | null }) {
  const { data } = await client.patch<MeResponse>("/api/v1/auth/profile", payload);
  return data;
}

export interface ChangePasswordPayload {
  current_password: string;
  new_password: string;
}

export async function changePassword(payload: ChangePasswordPayload) {
  const { data } = await client.post<LoginResponse>("/api/v1/auth/change-password", payload);
  return data;
}

export interface ListWrongQuestionParams {
  page: number;
  page_size: number;
  id?: number;
  keyword?: string;
  question_type_id?: number;
  knowledge_tag_id?: number;
  error_rate_level?: string;
  difficulty?: number;
  scope?: "mine" | "org" | "public" | "shared";
  organization_id?: number;
}

export async function listWrongQuestions(params: ListWrongQuestionParams) {
  const { data } = await client.get<WrongQuestionListResponse>("/api/v1/wrong-questions", { params });
  return data;
}

export async function listDeletedWrongQuestions(params: ListWrongQuestionParams) {
  const { data } = await client.get<WrongQuestionListResponse>("/api/v1/wrong-questions/recycle-bin", { params });
  return data;
}

export async function getWrongQuestion(id: number) {
  const { data } = await client.get<WrongQuestion>(`/api/v1/wrong-questions/${id}`);
  return data;
}

export async function analyzeWrongQuestion(id: number, focusSentences?: string[]) {
  const payload =
    focusSentences && focusSentences.length > 0
      ? { focus_sentences: focusSentences.slice(0, 3) }
      : {};
  const { data } = await client.post<WrongQuestionAiAnalysisOut>(
    `/api/v1/wrong-questions/${id}/ai-analyze`,
    payload,
    { timeout: 120000 },
  );
  return data;
}

export async function deleteWrongQuestion(id: number) {
  await client.delete(`/api/v1/wrong-questions/${id}`);
}

export interface UpdateWrongQuestionPayload {
  stem?: string;
  options?: (string | string[])[];
  correct_answer?: (string | string[] | null)[];
  wrong_answer?: (string | string[] | null)[];
  question_type_id?: number;
  knowledge_tag_ids?: number[];
  difficulty?: number | null;
  source?: string | null;
  note?: string | null;
  review_status?: string;
}

export async function updateWrongQuestion(id: number, payload: UpdateWrongQuestionPayload) {
  const { data } = await client.put<WrongQuestion>(`/api/v1/wrong-questions/${id}`, payload);
  return data;
}

export interface CreateWrongQuestionPayload {
  stem: string;
  options: (string | string[])[];
  correct_answer: (string | string[] | null)[];
  wrong_answer?: (string | string[] | null)[];
  question_type_id: number;
  knowledge_tag_ids: number[];
  difficulty?: number | null;
  source?: string | null;
  note?: string | null;
  review_status: string;
}

export async function createWrongQuestion(payload: CreateWrongQuestionPayload) {
  const { data } = await client.post<WrongQuestion>("/api/v1/wrong-questions", payload);
  return data;
}

export type AiExtractDraftItem = {
  local_id: string;
  stem: string;
  options: (string | string[])[];
  correct_answer: (string | string[] | null)[];
  wrong_answer?: (string | string[] | null)[];
  question_type_id: number | null;
  question_type_name?: string | null;
  knowledge_tag_ids: number[];
  knowledge_tag_names?: string[];
  difficulty?: number | null;
  source?: string | null;
  note?: string | null;
  confidence?: number | null;
  warnings?: string[];
  selected?: boolean;
};

export type AiExtractOut = {
  draft_id: string;
  items: AiExtractDraftItem[];
  image_urls: string[];
  raw_text?: string | null;
  model?: string | null;
};

export type AiExtractConfirmOut = {
  imported_count: number;
  ids: number[];
};

export function resolveMediaUrl(path: string) {
  if (!path) return path;
  if (/^https?:\/\//i.test(path)) return path;
  return `${API_BASE_URL}${path.startsWith("/") ? path : `/${path}`}`;
}

export async function aiExtractWrongQuestions(files: File[]) {
  const form = new FormData();
  files.forEach((file) => form.append("files", file));
  const { data } = await client.post<AiExtractOut>("/api/v1/wrong-questions/ai-extract", form, {
    timeout: 300000,
  });
  return data;
}

export type EntryChatItem = AiExtractDraftItem & {
  paper_no?: string | null;
};

export type EntryChatOut = {
  session_id: string;
  reply: string;
  phase: "chat" | "review" | string;
  image_urls: string[];
  items: EntryChatItem[];
  imported_count: number;
  imported_ids: number[];
};

export async function sendEntryChat(params: { sessionId?: string | null; text: string; files: File[] }) {
  const form = new FormData();
  form.append("text", params.text);
  if (params.sessionId) form.append("session_id", params.sessionId);
  params.files.forEach((file) => form.append("files", file));
  const { data } = await client.post<EntryChatOut>("/api/v1/wrong-questions/entry-chat", form, {
    timeout: 300000,
  });
  return data;
}

export async function confirmEntryChat(sessionId: string, items: EntryChatItem[]) {
  const { data } = await client.post<EntryChatOut>(
    `/api/v1/wrong-questions/entry-chat/${sessionId}/confirm`,
    { items },
    { timeout: 120000 },
  );
  return data;
}

export async function confirmAiExtract(draftId: string, items: AiExtractDraftItem[]) {
  const { data } = await client.post<AiExtractConfirmOut>(
    `/api/v1/wrong-questions/ai-extract/${draftId}/confirm`,
    { items },
    { timeout: 60000 },
  );
  return data;
}

export async function restoreWrongQuestion(id: number) {
  await client.post(`/api/v1/wrong-questions/${id}/restore`);
}

export async function permanentlyDeleteWrongQuestion(id: number) {
  await client.delete(`/api/v1/wrong-questions/recycle-bin/${id}`);
}

export async function emptyRecycleBin() {
  const { data } = await client.delete<{ status: string; deleted_count: number }>(
    "/api/v1/wrong-questions/recycle-bin",
  );
  return data;
}

export async function requestBankAccess(reason?: string) {
  const { data } = await client.post<QuestionClaimRequest>("/api/v1/wrong-questions/bank-access", {
    reason: reason || null,
  });
  return data;
}

export async function setQuestionPublic(id: number, isPublic: boolean) {
  const { data } = await client.post<WrongQuestion>(
    `/api/v1/wrong-questions/${id}/${isPublic ? "publish" : "unpublish"}`,
  );
  return data;
}

export async function setQuestionsPublicBatch(ids: number[], isPublic: boolean) {
  const { data } = await client.post<QuestionPublicBatchResult>(
    `/api/v1/wrong-questions/${isPublic ? "publish-batch" : "unpublish-batch"}`,
    { ids },
  );
  return data;
}

export async function listQuestionClaims(params: { page: number; page_size: number; status?: string }) {
  const { data } = await client.get<QuestionClaimListResponse>("/api/v1/admin/question-claims", { params });
  return data;
}

export async function approveQuestionClaim(id: number, reviewNote?: string) {
  const { data } = await client.post<QuestionClaimRequest>(`/api/v1/admin/question-claims/${id}/approve`, {
    review_note: reviewNote || null,
  });
  return data;
}

export async function rejectQuestionClaim(id: number, reviewNote?: string) {
  const { data } = await client.post<QuestionClaimRequest>(`/api/v1/admin/question-claims/${id}/reject`, {
    review_note: reviewNote || null,
  });
  return data;
}

export async function revokeQuestionClaim(id: number) {
  const { data } = await client.post<QuestionClaimRequest>(`/api/v1/admin/question-claims/${id}/revoke`);
  return data;
}

export async function getAiUsageSummary(params: { grain: "total" | "week" | "day"; actor_username?: string }) {
  const { data } = await client.get<AiUsageSummary>("/api/v1/admin/ai-usage", { params });
  return data;
}

export async function listActivityLogs(params: {
  page: number;
  page_size: number;
  action?: string;
  actor_username?: string;
}) {
  const { data } = await client.get<ActivityLogListResponse>("/api/v1/admin/activity-logs", { params });
  return data;
}

export async function listQuestionTypes() {
  const { data } = await client.get<QuestionType[]>("/api/v1/question-types");
  return data;
}

export async function listKnowledgeTags() {
  const { data } = await client.get<KnowledgeTag[]>("/api/v1/knowledge-tags");
  return data;
}

export type SuggestKnowledgeTagItem = {
  id: number;
  name: string;
  confidence?: number | null;
  reason?: string | null;
};

export type SuggestKnowledgeTagsOut = {
  knowledge_tag_ids: number[];
  items: SuggestKnowledgeTagItem[];
  model?: string | null;
  warnings?: string[];
};

export async function suggestKnowledgeTags(payload: {
  stem: string;
  options?: (string | string[])[];
  correct_answer?: (string | string[] | null)[];
  wrong_answer?: (string | string[] | null)[];
  question_type_name?: string | null;
  note?: string | null;
}) {
  const { data } = await client.post<SuggestKnowledgeTagsOut>(
    "/api/v1/wrong-questions/suggest-knowledge-tags",
    payload,
    { timeout: 90000 },
  );
  return data;
}

export interface ListPracticeRecordParams {
  page: number;
  page_size: number;
  wrong_question_id?: number;
}

export async function listPracticeRecords(params: ListPracticeRecordParams) {
  const { data } = await client.get<PracticeRecordListResponse>("/api/v1/practice-records", { params });
  return data;
}

export interface ListLearnerPracticeRecordParams {
  page: number;
  page_size: number;
  wrong_question_id?: number;
  username?: string;
  organization_id?: number;
}

export async function listLearnerPracticeRecords(params: ListLearnerPracticeRecordParams) {
  const { data } = await client.get<LearnerPracticeRecordListResponse>("/api/v1/practice-records/learner", { params });
  return data;
}

export async function getLearnerPracticeRecordDetail(recordId: number) {
  const { data } = await client.get<LearnerPracticeRecordDetail>(`/api/v1/practice-records/learner/${recordId}`);
  return data;
}

export async function listWrongQuestionAccuracyStats(
  limit = 50,
  params?: { wrong_question_id?: number; username?: string; organization_id?: number },
) {
  const { data } = await client.get<WrongQuestionAccuracyStat[]>("/api/v1/practice-stats/wrong-questions", {
    params: { limit, ...(params || {}) },
  });
  return data;
}

export async function analyzeLearningWeaknesses(limit = 50, username: string) {
  const { data } = await client.post<LearningWeaknessAnalysis>(
    "/api/v1/practice-stats/wrong-questions/ai-weakness-analysis",
    {},
    {
      params: { limit, username },
      timeout: 120000,
    },
  );
  return data;
}

export async function getLatestLearningWeaknessAnalysis(username: string) {
  try {
    const { data } = await client.get<LearningWeaknessAnalysis>(
      "/api/v1/practice-stats/weakness-analyses/latest",
      { params: { username } },
    );
    return data;
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "response" in error &&
      (error as { response?: { status?: number } }).response?.status === 404
    ) {
      return null;
    }
    throw error;
  }
}

export async function listLearningWeaknessAnalyses(params: {
  page?: number;
  page_size?: number;
  username: string;
}) {
  const { data } = await client.get<LearningWeaknessAnalysisListResponse>(
    "/api/v1/practice-stats/weakness-analyses",
    { params },
  );
  return data;
}

export async function getLearningWeaknessAnalysis(id: number) {
  const { data } = await client.get<LearningWeaknessAnalysis>(
    `/api/v1/practice-stats/weakness-analyses/${id}`,
  );
  return data;
}

export async function getKnowledgeLesson(params: {
  knowledge_point: string;
  weakness_analysis_id?: number | null;
}) {
  try {
    const { data } = await client.get<KnowledgeLesson>(
      "/api/v1/practice-stats/knowledge-lessons",
      { params },
    );
    return data;
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "response" in error &&
      (error as { response?: { status?: number } }).response?.status === 404
    ) {
      return null;
    }
    throw error;
  }
}

export async function createKnowledgeLesson(payload: {
  knowledge_point: string;
  evidence?: string | null;
  overall_summary?: string | null;
  weakness_analysis_id?: number | null;
  force?: boolean;
}) {
  const { data } = await client.post<KnowledgeLesson>(
    "/api/v1/practice-stats/knowledge-lessons",
    payload,
    { timeout: 120000 },
  );
  return data;
}

export async function regenerateKnowledgeLessonQuiz(payload: {
  knowledge_point: string;
  evidence?: string | null;
  avoid_stems?: string[];
  lesson_id?: number | null;
  weakness_analysis_id?: number | null;
}) {
  const { data } = await client.post<KnowledgeLessonQuiz>(
    "/api/v1/practice-stats/knowledge-lessons/quiz",
    payload,
    { timeout: 60000 },
  );
  return data;
}

export async function updateKnowledgeLesson(
  lessonId: number,
  payload: {
    student_message?: string;
    explanation?: string;
    key_points?: string[];
    examples?: { sentence: string; translation: string; analysis: string }[];
  },
) {
  const { data } = await client.patch<KnowledgeLesson>(
    `/api/v1/practice-stats/knowledge-lessons/${lessonId}`,
    payload,
  );
  return data;
}

export async function sendKnowledgeLesson(lessonId: number) {
  const { data } = await client.post<KnowledgeLesson>(
    `/api/v1/practice-stats/knowledge-lessons/${lessonId}/send`,
  );
  return data;
}

export async function listMyKnowledgeLessons() {
  const { data } = await client.get<StudentKnowledgeLesson[]>("/api/v1/me/knowledge-lessons");
  return data;
}

export async function gradeMyKnowledgeLesson(lessonId: number, userAnswer: string) {
  const { data } = await client.post<KnowledgeGradeResult>(
    `/api/v1/me/knowledge-lessons/${lessonId}/grade`,
    { user_answer: userAnswer },
    { timeout: 60000 },
  );
  return data;
}

export interface AdminCreateUserPayload {
  username: string;
  password: string;
  display_name?: string | null;
  role?: UserRole;
  is_active?: boolean;
  organization_id?: number | null;
  teacher_id?: number | null;
}

export async function listAdminUsers() {
  const { data } = await client.get<AdminUser[]>("/api/v1/admin/users");
  return data;
}

export async function listOrganizations() {
  const { data } = await client.get<Organization[]>("/api/v1/admin/organizations");
  return data;
}

export async function createOrganization(payload: {
  name: string;
  admin_username: string;
  admin_password: string;
  admin_display_name?: string | null;
  admin_is_active?: boolean;
}) {
  const { data } = await client.post<Organization>("/api/v1/admin/organizations", payload);
  return data;
}

export async function updateOrganization(organizationId: number, payload: { name: string }) {
  const { data } = await client.patch<Organization>(`/api/v1/admin/organizations/${organizationId}`, payload);
  return data;
}

export async function getStudentRoster() {
  const { data } = await client.get<StudentRoster>("/api/v1/admin/students/roster");
  return data;
}

export async function listStudentGroups(teacherId?: number) {
  const { data } = await client.get<StudentGroup[]>("/api/v1/admin/student-groups", {
    params: teacherId != null ? { teacher_id: teacherId } : undefined,
  });
  return data;
}

export async function createStudentGroup(payload: {
  name: string;
  teacher_id?: number | null;
  member_ids?: number[];
}) {
  const { data } = await client.post<StudentGroup>("/api/v1/admin/student-groups", payload);
  return data;
}

export async function updateStudentGroup(groupId: number, payload: { name: string }) {
  const { data } = await client.patch<StudentGroup>(`/api/v1/admin/student-groups/${groupId}`, payload);
  return data;
}

export async function setStudentGroupMembers(groupId: number, memberIds: number[]) {
  const { data } = await client.put<StudentGroup>(`/api/v1/admin/student-groups/${groupId}/members`, {
    member_ids: memberIds,
  });
  return data;
}

export async function addStudentGroupMembers(groupId: number, memberIds: number[]) {
  const { data } = await client.post<StudentGroup>(`/api/v1/admin/student-groups/${groupId}/members`, {
    member_ids: memberIds,
  });
  return data;
}

export async function removeStudentGroupMember(groupId: number, userId: number) {
  const { data } = await client.delete<StudentGroup>(
    `/api/v1/admin/student-groups/${groupId}/members/${userId}`,
  );
  return data;
}

export async function deleteStudentGroup(groupId: number) {
  await client.delete(`/api/v1/admin/student-groups/${groupId}`);
}

export async function getStudentPortrait(userId: number) {
  const { data } = await client.get<StudentPortrait>(`/api/v1/admin/students/${userId}/portrait`);
  return data;
}

export async function getMyPortrait() {
  const { data } = await client.get<StudentPortrait>("/api/v1/me/portrait");
  return data;
}

export async function createAdminUser(payload: AdminCreateUserPayload) {
  const { data } = await client.post<AdminUser>("/api/v1/admin/users", payload);
  return data;
}

export async function updateAdminUser(userId: number, payload: { display_name?: string | null }) {
  const { data } = await client.patch<AdminUser>(`/api/v1/admin/users/${userId}`, payload);
  return data;
}

export async function reassignStudentTeacher(userId: number, teacherId: number) {
  const { data } = await client.post<AdminUser>(`/api/v1/admin/users/${userId}/teacher`, {
    teacher_id: teacherId,
  });
  return data;
}

export async function setAdminUserRole(userId: number, role: UserRole) {
  const { data } = await client.post<AdminUser>(`/api/v1/admin/users/${userId}/role`, { role });
  return data;
}

export async function deleteAdminUser(userId: number) {
  await client.delete(`/api/v1/admin/users/${userId}`);
}

export async function setAdminUserActive(userId: number, isActive: boolean) {
  const { data } = await client.post<AdminUser>(`/api/v1/admin/users/${userId}/active`, { is_active: isActive });
  return data;
}

export async function resetAdminUserPassword(userId: number, newPassword: string) {
  await client.post(`/api/v1/admin/users/${userId}/reset-password`, { new_password: newPassword });
}

export interface CreateAssignmentPayload {
  title: string;
  description?: string;
  question_type_id: number;
  question_count: number;
  sources?: string[];
  ai_items?: AiExtractDraftItem[];
}

export type AssignmentQuestionPool = {
  question_type_id: number;
  question_type_name: string;
  available: number;
  includes_shared_bank?: boolean;
};

export type AssignmentGenerateOut = {
  items: AiExtractDraftItem[];
  available_in_bank: number;
  requested_count: number;
  generated_count: number;
  model?: string | null;
  warnings?: string[];
};

export async function getAssignmentQuestionPool(questionTypeId: number, sources?: string[]) {
  const { data } = await client.get<AssignmentQuestionPool>("/api/v1/admin/assignments/question-pool", {
    params: { question_type_id: questionTypeId, sources: sources?.join(",") || undefined },
  });
  return data;
}

export async function generateAssignmentQuestions(payload: {
  question_type_id: number;
  count: number;
  title?: string;
  sources?: string[];
}) {
  const { data } = await client.post<AssignmentGenerateOut>(
    "/api/v1/admin/assignments/generate-questions",
    payload,
    { timeout: 180000 },
  );
  return data;
}

export async function createAssignment(payload: CreateAssignmentPayload) {
  const { data } = await client.post<Assignment>("/api/v1/admin/assignments", payload);
  return data;
}

export async function listAssignments() {
  const { data } = await client.get<Assignment[]>("/api/v1/admin/assignments");
  return data;
}

export async function getAssignment(id: number) {
  const { data } = await client.get<AssignmentDetail>(`/api/v1/admin/assignments/${id}`);
  return data;
}

export async function closeAssignment(assignmentId: number) {
  const { data } = await client.post<Assignment>(`/api/v1/admin/assignments/${assignmentId}/close`);
  return data;
}

export async function deleteAssignment(assignmentId: number) {
  await client.delete(`/api/v1/admin/assignments/${assignmentId}`);
}

export async function assignUsers(assignmentId: number, userIds: number[], groupIds: number[] = []) {
  const { data } = await client.post<{ created: number }>(`/api/v1/admin/assignments/${assignmentId}/assign-users`, {
    user_ids: userIds,
    group_ids: groupIds,
  });
  return data;
}

export async function listAssignmentSubmissions(assignmentId: number) {
  const { data } = await client.get<AssignmentSubmissionItem[]>(`/api/v1/admin/assignments/${assignmentId}/submissions`);
  return data;
}

export async function getAssignmentSubmissionDetail(assignmentId: number, userId: number) {
  const { data } = await client.get<AssignmentSubmissionDetail>(
    `/api/v1/admin/assignments/${assignmentId}/submissions/${userId}`,
  );
  return data;
}

export async function listMyAssignments() {
  const { data } = await client.get<LearnerAssignmentListItem[]>("/api/v1/me/assignments");
  return data;
}

export async function getMyAssignment(id: number) {
  const { data } = await client.get<LearnerAssignmentDetail>(`/api/v1/me/assignments/${id}`);
  return data;
}

export async function getMyAssignmentReview(id: number) {
  const { data } = await client.get<LearnerAssignmentReview>(`/api/v1/me/assignments/${id}/review`);
  return data;
}

export async function saveMyAnswer(assignmentId: number, wrongQuestionId: number, userAnswer: unknown[]) {
  const { data } = await client.post<UserAnswer>(`/api/v1/me/assignments/${assignmentId}/answers`, {
    wrong_question_id: wrongQuestionId,
    user_answer: userAnswer,
  });
  return data;
}

export async function submitMyAssignment(assignmentId: number) {
  const { data } = await client.post<SubmitAssignmentResult>(`/api/v1/me/assignments/${assignmentId}/submit`);
  return data;
}
