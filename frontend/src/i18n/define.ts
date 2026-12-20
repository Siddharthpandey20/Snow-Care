/**
 * A message section keeps the English and Hindi text of one area side by side. The Hindi object must
 * have exactly the English keys (checked by TypeScript and by i18n.test.ts, which also checks that
 * every {placeholder} appears in both languages).
 */
export function section<const T extends Record<string, string>>(en: T, hi: { [K in keyof T]: string }) {
  return { en, hi };
}
