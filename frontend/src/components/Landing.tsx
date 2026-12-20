import { go } from "../App";
import { useI18n, type Key } from "../i18n";
import TopBar from "./TopBar";

const STEPS: [Key, Key][] = [
  ["land.s1t", "land.s1"], ["land.s2t", "land.s2"], ["land.s3t", "land.s3"],
  ["land.s4t", "land.s4"], ["land.s5t", "land.s5"], ["land.s6t", "land.s6"],
];

const CAPS: [Key, Key][] = [
  ["land.c1t", "land.c1"], ["land.c2t", "land.c2"], ["land.c3t", "land.c3"], ["land.c4t", "land.c4"],
  ["land.c5t", "land.c5"], ["land.c6t", "land.c6"], ["land.c7t", "land.c7"], ["land.c8t", "land.c8"],
];

const REPO = "https://github.com/siddharthpandey20/snowcare";

export default function Landing() {
  const { t } = useI18n();
  const Section = ({ id, eyebrow, title, children, tone = "white" }: { id: string; eyebrow: string; title: string; children: React.ReactNode; tone?: "white" | "canvas" }) => (
    <section aria-labelledby={id} className={`${tone === "white" ? "bg-white" : "bg-canvas"} border-t border-line`}>
      <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 lg:py-16">
        <p className="eyebrow">{eyebrow}</p>
        <h2 id={id} className="mt-1 max-w-3xl text-2xl font-semibold tracking-tight text-ink sm:text-[28px]">{title}</h2>
        <div className="mt-6">{children}</div>
      </div>
    </section>
  );

  return (
    <div className="min-h-screen bg-canvas">
      <TopBar route="landing" />
      <main id="main" tabIndex={-1} className="outline-none">
        {/* Hero */}
        <section className="bg-navy text-white">
          <div className="mx-auto grid max-w-6xl items-center gap-10 px-4 pb-14 pt-10 sm:px-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:pb-20 lg:pt-14">
            <div>
              <p className="text-sm text-white/70">{t("land.kicker")}</p>
              <h1 className="mt-3 text-[32px] font-semibold leading-[1.15] tracking-tight sm:text-[40px]">{t("land.title")}</h1>
              <p className="mt-4 max-w-xl text-[17px] leading-relaxed text-white/85">{t("land.lead")}</p>
              <div className="mt-7 flex flex-wrap gap-3">
                <button onClick={() => go("console")} className="btn bg-white px-5 text-navy hover:bg-white/90">{t("land.ctaConsole")}</button>
                <button onClick={() => go("field")} className="btn btn-on-dark px-5">{t("land.ctaField")}</button>
              </div>
              <p className="mt-5 max-w-xl border-l-2 border-[#f2b84b] pl-3 text-[13px] leading-relaxed text-white/75">{t("land.heroDisclosure")}</p>
            </div>
            <figure className="overflow-hidden rounded-[6px] border border-white/15 bg-white shadow-[0_12px_40px_rgb(0_0_0/0.25)]">
              <img src="/images/console.jpg" width={1440} height={900} alt={t("land.shotAlt")} className="block h-auto w-full" loading="eager" decoding="async" />
              <figcaption className="border-t border-line bg-subtle px-3 py-1.5 text-xs text-muted">{t("land.shotCaption")}</figcaption>
            </figure>
          </div>
        </section>

        {/* Problem and documented context */}
        <Section id="problem-h" eyebrow={t("land.problemEyebrow")} title={t("land.problemTitle")}>
          <div className="grid gap-8 lg:grid-cols-2">
            <div className="space-y-4 text-[15px] leading-relaxed text-ink">
              <p>{t("land.problem1")}</p>
              <p>{t("land.problem2")}</p>
            </div>
            <div className="space-y-4">
              <figure className="rounded-[6px] border border-line bg-subtle p-5">
                <p className="eyebrow">{t("land.caseEyebrow")}</p>
                <blockquote className="mt-2 text-[15px] leading-relaxed text-ink">{t("land.case")}</blockquote>
                <figcaption className="mt-3 text-xs text-muted">{t("land.caseSource")}</figcaption>
              </figure>
              <p className="note text-[13px]">{t("land.caseDistinct")}</p>
            </div>
          </div>
        </Section>

        {/* How it works */}
        <Section id="how-h" eyebrow={t("land.howEyebrow")} title={t("land.howTitle")} tone="canvas">
          <ol className="grid gap-px overflow-hidden rounded-[6px] border border-line bg-line sm:grid-cols-2 lg:grid-cols-3">
            {STEPS.map(([title, body], i) => (
              <li key={title} className="bg-white p-5">
                <span className="seg text-sm text-accent">{String(i + 1).padStart(2, "0")}</span>
                <h3 className="mt-1 font-semibold text-ink">{t(title)}</h3>
                <p className="mt-1.5 text-[14px] leading-relaxed text-muted">{t(body)}</p>
              </li>
            ))}
          </ol>
        </Section>

        {/* Capabilities */}
        <Section id="caps-h" eyebrow={t("land.capsEyebrow")} title={t("land.capsTitle")}>
          <dl className="grid gap-x-10 gap-y-6 md:grid-cols-2">
            {CAPS.map(([title, body]) => (
              <div key={title} className="border-l-2 border-accent pl-4">
                <dt className="font-semibold text-ink">{t(title)}</dt>
                <dd className="mt-1 text-[14px] leading-relaxed text-muted">{t(body)}</dd>
              </div>
            ))}
          </dl>
        </Section>

        {/* Transparency */}
        <Section id="honest-h" eyebrow={t("land.honestEyebrow")} title={t("land.honestTitle")} tone="canvas">
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-[6px] border border-line bg-white">
              <h3 className="border-b border-line px-5 py-3 font-semibold">{t("land.isTitle")}</h3>
              <ul className="space-y-2 px-5 py-4 text-[14px] leading-relaxed">
                {(["land.is1", "land.is2", "land.is3", "land.is4"] as Key[]).map((k) => <li key={k} className="flex gap-2"><span aria-hidden className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />{t(k)}</li>)}
              </ul>
            </div>
            <div className="rounded-[6px] border border-line bg-white">
              <h3 className="border-b border-line px-5 py-3 font-semibold">{t("land.notTitle")}</h3>
              <ul className="space-y-2 px-5 py-4 text-[14px] leading-relaxed">
                {(["land.not1", "land.not2", "land.not3", "land.not4", "land.not5"] as Key[]).map((k) => <li key={k} className="flex gap-2"><span aria-hidden className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-critical" />{t(k)}</li>)}
              </ul>
            </div>
          </div>
          <p className="mt-5 text-[13px] text-muted">
            {t("land.limitsLink")} <a className="link" href={`${REPO}#limitations`} target="_blank" rel="noreferrer">{t("land.limitsAnchor")}</a>
          </p>
        </Section>

        {/* Final call to action */}
        <section className="bg-navy text-white">
          <div className="mx-auto flex max-w-6xl flex-col items-start gap-5 px-4 py-12 sm:px-6 md:flex-row md:items-center md:justify-between">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight">{t("land.finalTitle")}</h2>
              <p className="mt-1 max-w-2xl text-white/80">{t("land.finalBody")}</p>
            </div>
            <div className="flex flex-wrap gap-3">
              <button onClick={() => go("console")} className="btn bg-white px-5 text-navy hover:bg-white/90">{t("land.ctaConsole")}</button>
              <button onClick={() => go("field")} className="btn btn-on-dark px-5">{t("land.ctaField")}</button>
            </div>
          </div>
        </section>
      </main>
      <footer className="border-t border-line bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap gap-x-6 gap-y-2 px-4 py-6 text-xs text-muted sm:px-6">
          <span>{t("land.footer1")}</span>
          <span>{t("land.footer2")}</span>
          <a className="link" href={REPO} target="_blank" rel="noreferrer">{t("land.source")}</a>
        </div>
      </footer>
    </div>
  );
}
