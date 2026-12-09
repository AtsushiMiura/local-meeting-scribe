import type { GlossaryEntry, ReplacementRule } from "../types";

export const GLOSSARY_CATEGORIES = ["医療", "ビジネス", "社内用語", "製品・サービス名", "その他"] as const;

export const SAMPLE_GLOSSARY: GlossaryEntry[] = [
  {
    id: "term-1",
    term: "HbA1c",
    reading: "ヘモグロビンエーワンシー",
    aliases: ["ヘモグロビンA1c", "エイチビーエーワンシー", "HBA1C"],
    category: "医療",
    note: "過去1〜2ヶ月の平均血糖指標"
  },
  {
    id: "term-2",
    term: "SGLT2阻害薬",
    reading: "エスジーエルティーツーそがいやく",
    aliases: ["SGLT2", "エスジーエルティー2阻害薬"],
    category: "医療",
    note: "糖尿病・心不全・CKD治療薬"
  },
  {
    id: "term-3",
    term: "eGFR",
    reading: "イージーエフアール",
    aliases: ["推算糸球体濾過量", "イージーエフアル"],
    category: "医療",
    note: "腎機能指標"
  },
  {
    id: "term-4",
    term: "Entra ID",
    reading: "エントラアイディー",
    aliases: ["エントラID", "Azure AD", "アジュールAD"],
    category: "製品・サービス名",
    note: "Microsoft 365 の認証基盤"
  },
  {
    id: "term-5",
    term: "PoC",
    reading: "ピーオーシー",
    aliases: ["ポック", "概念実証"],
    category: "ビジネス",
    note: "Proof of Concept"
  },
  {
    id: "term-6",
    term: "MRR",
    reading: "エムアールアール",
    aliases: ["月次経常収益"],
    category: "ビジネス",
    note: "Monthly Recurring Revenue"
  }
];

/** @deprecated Use SAMPLE_GLOSSARY */
export const SAMPLE_MEDICAL_GLOSSARY = SAMPLE_GLOSSARY;

export const SAMPLE_REPLACEMENT_RULES: ReplacementRule[] = [
  {
    id: "rule-1",
    pattern: "ヘモグロビンエーワンシー",
    replacement: "HbA1c",
    note: "カタカナ読みを標準表記へ"
  },
  {
    id: "rule-2",
    pattern: "エントラアイディー",
    replacement: "Entra ID",
    note: "製品名の英語表記を維持"
  },
  {
    id: "rule-3",
    pattern: "イージーエフアール",
    replacement: "eGFR",
    note: "検査表記統一"
  }
];

/**
 * Layer 1: Deterministic rule-based replacement applied right after ASR.
 */
export function applyReplacementRules(text: string, rules: ReplacementRule[]): string {
  let out = text;
  for (const rule of rules) {
    if (!rule.pattern) continue;
    try {
      if (rule.isRegex) {
        const re = new RegExp(rule.pattern, "gi");
        out = out.replace(re, rule.replacement);
      } else {
        out = out.split(rule.pattern).join(rule.replacement);
      }
    } catch {
      // Skip invalid regex safely
    }
  }
  return out;
}

function normalizeForMatch(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s・\-_、。,.\(\)（）「」『』]/g, "");
}

function bigrams(s: string): Set<string> {
  const n = normalizeForMatch(s);
  const set = new Set<string>();
  if (n.length === 0) return set;
  if (n.length === 1) {
    set.add(n);
    return set;
  }
  for (let i = 0; i < n.length - 1; i++) {
    set.add(n.slice(i, i + 2));
  }
  return set;
}

function bigramOverlapScore(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersect = 0;
  for (const g of a) {
    if (b.has(g)) intersect++;
  }
  return intersect / Math.min(a.size, b.size);
}

/**
 * Layer 2: Lightweight local retrieval for terminology glossary entries.
 */
export function selectRelevantGlossaryEntries(
  transcript: string,
  glossary: GlossaryEntry[],
  maxTerms = 45
): GlossaryEntry[] {
  if (glossary.length === 0) return [];
  if (glossary.length <= maxTerms) return glossary;

  const normText = normalizeForMatch(transcript);
  const textBigrams = bigrams(normText);

  const scored = glossary.map((entry) => {
    const keys = [entry.term, entry.reading ?? "", ...entry.aliases].filter(Boolean);
    let best = 0;
    for (const key of keys) {
      const nk = normalizeForMatch(key);
      if (!nk) continue;
      if (normText.includes(nk)) {
        best = Math.max(best, 1.0);
        break;
      }
      const score = bigramOverlapScore(bigrams(nk), textBigrams);
      if (score > best) best = score;
    }
    return { entry, score: best };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored
    .filter((item) => item.score >= 0.25)
    .slice(0, maxTerms)
    .map((item) => item.entry);
}

export function formatGlossaryForPrompt(entries: GlossaryEntry[]): string {
  if (entries.length === 0) return "（用語辞書なし）";
  return entries
    .map((e) => {
      const parts = [e.term];
      if (e.reading) parts.push(`読み:${e.reading}`);
      if (e.aliases.length > 0) parts.push(`別名/誤変換例:${e.aliases.join("/")}`);
      if (e.category) parts.push(`分類:${e.category}`);
      if (e.note) parts.push(`補足:${e.note}`);
      return `- ${parts.join(" | ")}`;
    })
    .join("\n");
}

export function parseGlossaryCsv(csvText: string): GlossaryEntry[] {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
  const entries: GlossaryEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cols = lines[i].split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
    if (i === 0 && (cols[0].toLowerCase() === "term" || cols[0] === "用語")) continue;
    const term = cols[0];
    if (!term) continue;
    const reading = cols[1] || undefined;
    const aliases = cols[2]
      ? cols[2]
          .split("|")
          .map((a) => a.trim())
          .filter(Boolean)
      : [];
    const category = cols[3] || undefined;
    const note = cols[4] || undefined;
    entries.push({
      id: `imp-${Date.now()}-${i}`,
      term,
      reading,
      aliases,
      category,
      note
    });
  }
  return entries;
}

export function exportGlossaryCsv(entries: GlossaryEntry[]): string {
  const header = "term,reading,aliases,category,note";
  const rows = entries.map((e) =>
    [e.term, e.reading ?? "", e.aliases.join("|"), e.category ?? "", e.note ?? ""]
      .map((v) => `"${v.replace(/"/g, '""')}"`)
      .join(",")
  );
  return [header, ...rows].join("\n");
}
