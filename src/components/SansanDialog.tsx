import * as React from "react";
import { Loader2, Search, Send, UserCheck } from "lucide-react";
import {
  mapCaptureModeToSansanType,
  registerSansanContact,
  roundToMinuteIso,
  SANSAN_API_KEY_SECRET_NAME,
  SANSAN_CONTACT_TYPE_OPTIONS,
  searchSansanBizCards,
  type SansanBizCardCandidate,
  type SansanContactType
} from "@/integrations/sansan";
import { loadEncryptedSecret } from "@/storage/cryptoStore";
import type { MeetingSession } from "@/types";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { Textarea } from "./ui/textarea";

interface SansanDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  session: MeetingSession | null;
  summaryText: string;
  onRegistered: (contactId: string) => void;
  onOpenSettings: () => void;
}

export function SansanDialog({
  open,
  onOpenChange,
  session,
  summaryText,
  onRegistered,
  onOpenSettings
}: SansanDialogProps) {
  const [title, setTitle] = React.useState("");
  const [contactType, setContactType] = React.useState<SansanContactType>("OnlineMeeting");
  const [startTime, setStartTime] = React.useState("");
  const [endTime, setEndTime] = React.useState("");
  const [location, setLocation] = React.useState("");
  const [companyName, setCompanyName] = React.useState("");
  const [lastName, setLastName] = React.useState("");
  const [firstName, setFirstName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [memo, setMemo] = React.useState("");

  const [searchQuery, setSearchQuery] = React.useState("");
  const [searching, setSearching] = React.useState(false);
  const [candidates, setCandidates] = React.useState<SansanBizCardCandidate[]>([]);
  const [submitting, setSubmitting] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{ type: "error" | "ok"; text: string } | null>(null);

  React.useEffect(() => {
    if (!open || !session) return;
    setTitle(session.title || "商談記録");
    setContactType(mapCaptureModeToSansanType(session.captureMode));
    const startMs = session.createdAt || Date.now();
    const endMs = Math.max(startMs + 60_000, startMs + Math.round((session.durationSec || 60) * 1000));
    setStartTime(roundToMinuteIso(startMs));
    setEndTime(roundToMinuteIso(endMs));
    setMemo(summaryText);
    setFeedback(null);
    setCandidates([]);
  }, [open, session, summaryText]);

  async function handleSearchBizCards() {
    if (!searchQuery.trim()) return;
    setFeedback(null);
    setSearching(true);
    try {
      const apiKey = await loadEncryptedSecret(SANSAN_API_KEY_SECRET_NAME);
      if (!apiKey) {
        setFeedback({
          type: "error",
          text: "Sansan API Key が未設定です。「履歴・設定」タブで暗号化保存してください。"
        });
        return;
      }
      const q = searchQuery.trim();
      const results = await searchSansanBizCards(
        apiKey,
        q.includes("@") ? { email: q } : { companyName: q }
      );
      setCandidates(results);
      if (results.length === 0) {
        setFeedback({ type: "error", text: "該当する名刺が見つかりませんでした。手入力も可能です。" });
      }
    } catch (err) {
      setFeedback({ type: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSearching(false);
    }
  }

  function pickCandidate(c: SansanBizCardCandidate) {
    setCompanyName(c.companyName);
    setLastName(c.lastName);
    setFirstName(c.firstName);
    setEmail(c.email);
    setCandidates([]);
    setFeedback({ type: "ok", text: `名刺を選択しました: ${c.companyName} ${c.lastName} ${c.firstName}` });
  }

  async function handleSubmit() {
    setFeedback(null);
    setSubmitting(true);
    try {
      const apiKey = await loadEncryptedSecret(SANSAN_API_KEY_SECRET_NAME);
      if (!apiKey) {
        setFeedback({
          type: "error",
          text: "Sansan API Key が未設定です。「履歴・設定」タブで個人 API Key を登録してください。"
        });
        return;
      }
      const res = await registerSansanContact(apiKey, {
        startTime: startTime.trim(),
        endTime: endTime.trim(),
        type: contactType,
        title: title.trim() || undefined,
        location: location.trim() || undefined,
        memo: memo.trim() || undefined,
        externalAttendees: [
          {
            companyName: companyName.trim() || undefined,
            lastName: lastName.trim() || undefined,
            firstName: firstName.trim() || undefined,
            email: email.trim() || undefined
          }
        ]
      });
      onRegistered(res.id);
      onOpenChange(false);
    } catch (err) {
      setFeedback({ type: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Sansan コンタクト登録（送信前確認）</DialogTitle>
          <DialogDescription>
            POST /v6.0/reports へ送信します。内容を確認・編集してから登録してください。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2.5">
          {/* Quick BizCard Search */}
          <div className="space-y-1">
            <label className="text-[11px] font-medium text-muted-foreground">
              相手先名刺を検索（会社名 or メール）
            </label>
            <div className="flex gap-1.5">
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="例: 株式会社〇〇 / taro@example.com"
                onKeyDown={(e) => e.key === "Enter" && handleSearchBizCards()}
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleSearchBizCards}
                disabled={searching}
              >
                {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                検索
              </Button>
            </div>
            {candidates.length > 0 && (
              <ul className="max-h-28 space-y-1 overflow-y-auto rounded-md border bg-muted/40 p-1.5">
                {candidates.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => pickCandidate(c)}
                      className="flex w-full items-center justify-between rounded px-2 py-1 text-left text-[11px] hover:bg-accent hover:text-accent-foreground"
                    >
                      <span className="truncate font-medium">
                        {c.companyName} / {c.lastName} {c.firstName}
                      </span>
                      <UserCheck className="h-3 w-3 shrink-0 text-primary" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Attendee Fields */}
          <div className="grid grid-cols-2 gap-1.5">
            <Input
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              placeholder="会社名 *"
            />
            <Input
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="メール (任意)"
            />
            <Input
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              placeholder="姓 *"
            />
            <Input
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              placeholder="名"
            />
          </div>

          {/* Contact Metadata */}
          <div className="grid grid-cols-2 gap-1.5">
            <div className="space-y-1">
              <label className="text-[10px] text-muted-foreground">区分 (type)</label>
              <Select
                value={contactType}
                onChange={(e) => setContactType(e.target.value as SansanContactType)}
              >
                {SANSAN_CONTACT_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-1">
              <label className="text-[10px] text-muted-foreground">場所 (任意)</label>
              <Input
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="オンライン / 会議室A"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <div className="space-y-1">
              <label className="text-[10px] text-muted-foreground">開始日時 (秒:00固定)</label>
              <Input value={startTime} onChange={(e) => setStartTime(e.target.value)} />
            </div>
            <div className="space-y-1">
              <label className="text-[10px] text-muted-foreground">終了日時 (秒:00固定)</label>
              <Input value={endTime} onChange={(e) => setEndTime(e.target.value)} />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[10px] text-muted-foreground">タイトル</label>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>

          <div className="space-y-1">
            <label className="text-[10px] text-muted-foreground">コンタクトメモ (編集可)</label>
            <Textarea
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              rows={7}
              className="font-mono text-[11px] leading-relaxed"
            />
          </div>

          {feedback && (
            <div
              className={`rounded-md border px-2.5 py-1.5 text-[11px] ${
                feedback.type === "error"
                  ? "border-destructive/40 bg-destructive/10 text-destructive"
                  : "border-primary/40 bg-accent text-accent-foreground"
              }`}
            >
              <p>{feedback.text}</p>
              {feedback.text.includes("未設定") && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenChange(false);
                    onOpenSettings();
                  }}
                  className="mt-1 underline"
                >
                  設定タブを開く
                </button>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            キャンセル
          </Button>
          <Button type="button" size="sm" onClick={handleSubmit} disabled={submitting}>
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            Sansan へ登録
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
