import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { setFormatLang } from "../lib/format";
import { messages, type Key, type Lang, type PluralBase } from "./messages";

export type { Key, Lang } from "./messages";
export const LANGS: { code: Lang; label: string; native: string }[] = [
  { code: "en", label: "English", native: "English" },
  { code: "hi", label: "Hindi", native: "हिन्दी" },
];
const STORAGE_KEY = "snowcare.lang";

export type Params = Record<string, string | number>;

function interpolate(text: string, params?: Params): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

/** Translate outside React (tests, helpers). */
export function translate(lang: Lang, key: Key, params?: Params): string {
  const text = messages[lang][key] ?? messages.en[key] ?? key;
  return interpolate(text, params);
}

export function translatePlural(lang: Lang, base: PluralBase, n: number, params?: Params): string {
  const key = (n === 1 ? `${base}_one` : `${base}_other`) as Key;
  return translate(lang, key, { n, ...params });
}

export function initialLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "en" || saved === "hi") return saved;
  } catch { /* storage unavailable */ }
  return "en";
}

interface I18n {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: (key: Key, params?: Params) => string;
  tn: (base: PluralBase, n: number, params?: Params) => string;
  /** Translate a key built at runtime (e.g. "status.blocked"), falling back to the given text. */
  tk: (key: string, fallback?: string, params?: Params) => string;
}

const Ctx = createContext<I18n | null>(null);

export function I18nProvider({ children, lang: forced }: { children: ReactNode; lang?: Lang }) {
  const [lang, setLangState] = useState<Lang>(() => forced ?? initialLang());
  setFormatLang(lang);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem(STORAGE_KEY, l);
    } catch { /* storage unavailable */ }
  }, []);
  const value = useMemo<I18n>(() => ({
    lang,
    setLang,
    t: (key, params) => translate(lang, key, params),
    tn: (base, n, params) => translatePlural(lang, base, n, params),
    tk: (key, fallback, params) => (key in messages.en ? translate(lang, key as Key, params) : interpolate(fallback ?? key, params)),
  }), [lang, setLang]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n(): I18n {
  const v = useContext(Ctx);
  if (!v) throw new Error("useI18n outside I18nProvider");
  return v;
}

export function LanguageSelect({ className = "", tone = "dark" }: { className?: string; tone?: "dark" | "light" }) {
  const { lang, setLang, t } = useI18n();
  return (
    <label className={`flex items-center gap-1.5 text-xs ${className}`}>
      <span className="sr-only">{t("common.language")}</span>
      <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z" /></svg>
      <select value={lang} onChange={(e) => setLang(e.target.value as Lang)} aria-label={t("common.language")}
        className={tone === "dark"
          ? "rounded-[4px] border border-white/25 bg-transparent px-1.5 py-1 text-xs text-white [&>option]:text-ink"
          : "rounded-[4px] border border-line bg-white px-1.5 py-1 text-xs text-ink"}>
        {LANGS.map((l) => <option key={l.code} value={l.code} lang={l.code}>{l.native}</option>)}
      </select>
    </label>
  );
}
