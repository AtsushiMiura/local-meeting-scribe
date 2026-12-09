import type { CaptureMode } from "../types";

export const SANSAN_API_BASE = "https://api.sansan.com/v6.0";
export const SANSAN_API_KEY_SECRET_NAME = "sansan_api_key";

export type SansanContactType =
  | "OnlineMeeting"
  | "Meeting"
  | "Visit"
  | "MeetingAtOffice"
  | "Call"
  | "OutboundCall"
  | "InboundCall"
  | "Email"
  | "SentEmail"
  | "ReceivedEmail";

export const DEFAULT_SANSAN_CONTACT_TYPE: SansanContactType = "OnlineMeeting";

export const SANSAN_CONTACT_TYPE_OPTIONS: Array<{ value: SansanContactType; label: string }> = [
  { value: "OnlineMeeting", label: "オンライン会議 (OnlineMeeting)" },
  { value: "Meeting", label: "面会 (Meeting)" }
];

export interface SansanExternalAttendee {
  companyName?: string;
  lastName?: string;
  firstName?: string;
  email?: string;
}

export interface SansanReportRequest {
  startTime: string;
  endTime: string;
  externalAttendees: SansanExternalAttendee[];
  internalAttendeeUserIds?: string[];
  type: SansanContactType;
  title?: string;
  location?: string;
  memo?: string;
}

export interface SansanReportResponse {
  id: string;
  registeredTime: string;
  startTime: string;
  endTime: string;
  title?: string;
}

export interface SansanBizCardCandidate {
  id: string;
  personId?: string;
  companyName: string;
  lastName: string;
  firstName: string;
  email: string;
  departmentName?: string;
  title?: string;
}

/**
 * Formats a timestamp into Sansan Open API v6.0 required format:
 * "YYYY-MM-DDThh:mm:00+09:00" (seconds MUST be "00").
 */
export function roundToMinuteIso(epochMs: number, tzOffsetMinutes?: number): string {
  const d = new Date(epochMs);
  const offsetMin = tzOffsetMinutes ?? -d.getTimezoneOffset();
  const shifted = new Date(epochMs + offsetMin * 60_000);

  const yyyy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(shifted.getUTCDate()).padStart(2, "0");
  const hh = String(shifted.getUTCHours()).padStart(2, "0");
  const mi = String(shifted.getUTCMinutes()).padStart(2, "0");

  const sign = offsetMin >= 0 ? "+" : "-";
  const absOffset = Math.abs(offsetMin);
  const offH = String(Math.floor(absOffset / 60)).padStart(2, "0");
  const offM = String(absOffset % 60).padStart(2, "0");

  return `${yyyy}-${mm}-${dd}T${hh}:${mi}:00${sign}${offH}:${offM}`;
}

export function mapCaptureModeToSansanType(_mode?: CaptureMode): SansanContactType {
  return DEFAULT_SANSAN_CONTACT_TYPE;
}

export function validateSansanReportPayload(payload: SansanReportRequest): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00[+-]\d{2}:\d{2}$/.test(payload.startTime)) {
    return "開始日時は YYYY-MM-DDThh:mm:00+09:00 形式（秒は 00 固定）で指定してください。";
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00[+-]\d{2}:\d{2}$/.test(payload.endTime)) {
    return "終了日時は YYYY-MM-DDThh:mm:00+09:00 形式（秒は 00 固定）で指定してください。";
  }
  if (!payload.externalAttendees || payload.externalAttendees.length === 0) {
    return "社外出席者を1名以上指定してください。";
  }
  for (const att of payload.externalAttendees) {
    if (!att.companyName?.trim() && !att.lastName?.trim() && !att.firstName?.trim()) {
      return "社外出席者は「会社名」「姓」「名」のいずれか1つ以上が必須です。";
    }
  }
  return null;
}

/**
 * Search existing Sansan business cards to avoid typos when populating externalAttendees.
 * Uses GET /v6.0/bizCards/search with X-Sansan-Api-Key.
 */
export async function searchSansanBizCards(
  apiKey: string,
  query: { companyName?: string; name?: string; email?: string },
  fetchImpl: typeof fetch = fetch
): Promise<SansanBizCardCandidate[]> {
  const params = new URLSearchParams();
  if (query.companyName?.trim()) params.set("companyName", query.companyName.trim());
  if (query.name?.trim()) params.set("name", query.name.trim());
  if (query.email?.trim()) params.set("email", query.email.trim());
  params.set("range", "all");
  params.set("limit", "10");

  if (!params.has("companyName") && !params.has("name") && !params.has("email")) {
    return [];
  }

  const resp = await fetchImpl(`${SANSAN_API_BASE}/bizCards/search?${params.toString()}`, {
    method: "GET",
    headers: {
      "X-Sansan-Api-Key": apiKey.trim(),
      Accept: "application/json"
    }
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`Sansan 名刺検索エラー (${resp.status}): ${errText || resp.statusText}`);
  }

  const json = (await resp.json()) as {
    data?: Array<{
      id?: string;
      personId?: string;
      companyName?: string;
      lastName?: string;
      firstName?: string;
      email?: string;
      departmentName?: string;
      title?: string;
    }>;
  };

  return (json.data ?? []).map((item) => ({
    id: item.id ?? "",
    personId: item.personId,
    companyName: item.companyName ?? "",
    lastName: item.lastName ?? "",
    firstName: item.firstName ?? "",
    email: item.email ?? "",
    departmentName: item.departmentName,
    title: item.title
  }));
}

/**
 * Registers a meeting/sales contact record via Sansan Open API v6.0 POST /reports.
 */
export async function registerSansanContact(
  apiKey: string,
  payload: SansanReportRequest,
  fetchImpl: typeof fetch = fetch
): Promise<SansanReportResponse> {
  const validationError = validateSansanReportPayload(payload);
  if (validationError) {
    throw new Error(validationError);
  }

  const sanitized: SansanReportRequest = {
    ...payload,
    externalAttendees: payload.externalAttendees.map((a) => ({
      ...(a.companyName?.trim() ? { companyName: a.companyName.trim().slice(0, 250) } : {}),
      ...(a.lastName?.trim() ? { lastName: a.lastName.trim().slice(0, 250) } : {}),
      ...(a.firstName?.trim() ? { firstName: a.firstName.trim().slice(0, 250) } : {}),
      ...(a.email?.trim() ? { email: a.email.trim().slice(0, 250) } : {})
    }))
  };

  const resp = await fetchImpl(`${SANSAN_API_BASE}/reports`, {
    method: "POST",
    headers: {
      "X-Sansan-Api-Key": apiKey.trim(),
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify(sanitized)
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`Sansan コンタクト登録エラー (${resp.status}): ${errText || resp.statusText}`);
  }

  return (await resp.json()) as SansanReportResponse;
}
