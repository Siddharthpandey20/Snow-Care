import { describe, expect, it } from "vitest";
import { translate, translatePlural } from ".";
import { messages, sectionKeys, type Key } from "./messages";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const DEVANAGARI = /[\u0900-\u097F]/;
// Strings that are legitimately identical in both languages (product names, codes).
const SAME_OK = new Set<Key>(["compare.snowcare", "land.resSnow"]);

describe("i18n catalogue", () => {
  const en = messages.en;
  const hi = messages.hi;
  const keys = Object.keys(en) as Key[];

  it("has the same keys in English and Hindi", () => {
    expect(Object.keys(hi).sort()).toEqual([...keys].sort());
  });

  it("defines every key once across sections", () => {
    const all = sectionKeys.flat();
    expect(all.length).toBe(new Set(all).size);
  });

  it("uses the same placeholders in both languages", () => {
    const bad = keys.filter((k) => placeholders(en[k]).join() !== placeholders(hi[k]).join());
    expect(bad).toEqual([]);
  });

  it("has no empty strings", () => {
    expect(keys.filter((k) => !en[k].trim() || !hi[k].trim())).toEqual([]);
  });

  it("writes Hindi in Devanagari (not left in English)", () => {
    const untranslated = keys.filter((k) => !SAME_OK.has(k) && !DEVANAGARI.test(hi[k]));
    expect(untranslated).toEqual([]);
  });

  it("defines both plural forms wherever one exists", () => {
    const bases = new Set(keys.filter((k) => /_(one|other)$/.test(k)).map((k) => k.replace(/_(one|other)$/, "")));
    for (const b of bases) {
      expect(keys).toContain(`${b}_one`);
      expect(keys).toContain(`${b}_other`);
    }
  });

  it("follows the Hindi glossary (docs/HINDI_GLOSSARY.md)", () => {
    // Each pair: a variant that must not appear, and the glossary term to use instead.
    const avoid: [RegExp, string][] = [
      [/सफाई/, "सफ़ाई"], [/फील्ड/, "फ़ील्ड"], [/शिफ्ट|शिफ़्ट/, "पाली"], [/सिफारिश/, "सिफ़ारिश"], [/डेडलाइन/, "समय-सीमा"],
      [/सेगमेंट/, "खंड"], [/क्लीयरेंस/, "सफ़ाई"], [/सिमुलेटेड|सिम्युलेशन/, "सिम्युलेटेड / सिमुलेशन"], [/सुझाई गई/, "अनुशंसित"],
      [/जरूरत/, "ज़रूरत"], [/संचालक/, "ऑपरेटर"],
    ];
    const bad = keys.flatMap((k) => avoid.filter(([re]) => re.test(hi[k])).map(([, use]) => `${k}: use ${use}`));
    expect(bad).toEqual([]);
  });

  it("interpolates and pluralises", () => {
    expect(translate("en", "rec.approve", { seg: "KUP-004" })).toBe("Approve KUP-004");
    expect(translate("hi", "rec.approve", { seg: "KUP-004" })).toBe("KUP-004 स्वीकृत करें");
    expect(translatePlural("en", "rec.inputs", 1)).toBe("Inputs: 1 road relied on");
    expect(translatePlural("en", "rec.inputs", 3)).toBe("Inputs: 3 roads relied on");
  });
});
