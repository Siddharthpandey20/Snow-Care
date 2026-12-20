import optimality from "../data/optimality.json";
import results from "../data/results.json";
import { useI18n, type Key } from "../i18n";
import TopBar from "./TopBar";

const STEPS: [Key, Key][] = [
  ["land.s1t", "land.s1"], ["land.s2t", "land.s2"], ["land.s3t", "land.s3"],
  ["land.s4t", "land.s4"], ["land.s5t", "land.s5"], ["land.s6t", "land.s6"],
];

const CAPS: [Key, Key][] = [
  ["land.c1t", "land.c1"], ["land.c9t", "land.c9"], ["land.c2t", "land.c2"], ["land.c3t", "land.c3"], ["land.c4t", "land.c4"],
  ["land.c10t", "land.c10"], ["land.c5t", "land.c5"], ["land.c6t", "land.c6"], ["land.c7t", "land.c7"], ["land.c8t", "land.c8"],
];

const FACTS: [Key, Key][] = [["land.fact1k", "land.fact1"], ["land.fact2k", "land.fact2"], ["land.fact3k", "land.fact3"], ["land.fact4k", "land.fact4"]];
const DATA: [Key, Key][] = [["land.dataK1", "land.dataV1"], ["land.dataK2", "land.dataV2"], ["land.dataK3", "land.dataV3"], ["land.dataK4", "land.dataV4"], ["land.dataK5", "land.dataV5"]];

const REPO = "https://github.com/siddharthpandey20/snowcare";

type Row = (typeof results.scenarios)[number];
type M = Row["baseline"];

/** A numbered editorial section: a heavy rule, a mono section number, then the heading. */
function Section({ id, n, eyebrow, title, children, tone = "paper" }: { id: string; n: number; eyebrow: string; title: string; children: React.ReactNode; tone?: "paper" | "white" }) {
  return (
    <section aria-labelledby={id} className={tone === "white" ? "bg-white" : "bg-canvas"}>
      <div className="mx-auto max-w-7xl px-4 py-14 sm:px-8 lg:py-20">
        <div className="grid gap-x-10 gap-y-3 border-t-2 border-ink pt-4 lg:grid-cols-12">
          <p className="flex items-baseline gap-3 lg:col-span-3">
            <span className="seg text-sm font-semibold text-ink">{String(n).padStart(2, "0")}</span>
            <span className="eyebrow">{eyebrow}</span>
          </p>
          <h2 id={id} className="display text-[30px] text-ink sm:text-[40px] lg:col-span-9">{title}</h2>
        </div>
        <div className="mt-10">{children}</div>
      </div>
    </section>
  );
}

/** The principle as a diagram: the same small network, cleared in two different orders. Not a scenario result. */
function OrderDiagram({ access }: { access: boolean }) {
  const { t } = useI18n();
  // order[i] is the clearance order of segment i: highway, district road, village road
  const order = access ? [3, 2, 1] : [1, 2, 3];
  const seg = (d: string, i: number, w: number) => (
    <g key={i}>
      <path d={d} fill="none" stroke="#fff" strokeWidth={w + 4} strokeLinecap="square" />
      <path d={d} fill="none" stroke={order[i] === 1 ? "#f06a1a" : "#B42318"} strokeWidth={w} strokeDasharray={order[i] === 1 ? undefined : "5 3"} strokeLinecap="butt" />
    </g>
  );
  const badge = (x: number, y: number, i: number) => (
    <g key={`b${i}`}>
      <rect x={x - 11} y={y - 11} width={22} height={22} fill={order[i] === 1 ? "#f06a1a" : "#12171e"} />
      <text x={x} y={y + 4.5} textAnchor="middle" fontSize={13} fontWeight={700} fill="#fff" className="font-mono">{order[i]}</text>
    </g>
  );
  return (
    <svg viewBox="0 0 360 220" className="block h-auto w-full" role="img"
      aria-label={`${access ? t("land.whyAccess") : t("land.whyFixed")}: ${t("land.dOrder")} ${t("land.dHighway")} ${order[0]}, ${t("land.dDistrict")} ${order[1]}, ${t("land.dVillage")} ${order[2]}`}>
      <rect width="360" height="220" fill="#ecebe6" />
      {seg("M20 40 H340", 0, 8)}
      {seg("M180 40 V120 H300", 1, 6)}
      {seg("M180 120 L80 185", 2, 4)}
      {/* depot */}
      <rect x="10" y="30" width="20" height="20" fill="#555c66" stroke="#fff" strokeWidth="2" />
      <text x="20" y="44" textAnchor="middle" fontSize="10" fontWeight="700" fill="#fff">D</text>
      {/* hospital at the district junction */}
      <rect x="168" y="108" width="24" height="24" fill="#0F766E" stroke="#fff" strokeWidth="2" />
      <path d="M177 112h6v6h6v6h-6v6h-6v-6h-6v-6h6z" fill="#fff" />
      {/* village with a waiting patient */}
      <circle cx="80" cy="185" r="10" fill="#B42318" stroke="#12171e" strokeWidth="2.5" />
      <text x="80" y="189" textAnchor="middle" fontSize="10" fontWeight="700" fill="#fff">1</text>
      {badge(270, 40, 0)}
      {badge(285, 120, 1)}
      {badge(125, 155, 2)}
      <g fontSize="11" fill="#151a21">
        <text x="40" y="28">{t("land.dHighway")}</text>
        <text x="198" y="105">{t("land.dFacility")}</text>
        <text x="236" y="146">{t("land.dDistrict")}</text>
        <text x="36" y="140">{t("land.dVillage")}</text>
        <text x="96" y="205">{t("land.dPatient")}</text>
      </g>
    </svg>
  );
}

function ResultCell({ m, strong }: { m: M | null; strong?: boolean }) {
  const { t } = useI18n();
  if (!m) return <td className="text-muted">—</td>;
  return (
    <td className={strong ? "bg-accent-soft/50" : undefined}>
      <span className={`seg block whitespace-nowrap ${strong ? "font-semibold" : ""}`}>{t("land.resCell", { r: m.restored_access, d: m.restored_before_deadline })}</span>
      <span className="block whitespace-nowrap text-[11.5px] text-muted">{t("land.resUnreach", { u: m.still_unreachable })}</span>
    </td>
  );
}

const OUTCOME_TONE: Record<string, string> = { snowcare: "tag-ok", baseline: "tag-critical", mixed: "tag-warn", same: "tag-neutral" };

export default function Landing() {
  const { t, tk } = useI18n();

  return (
    <div className="min-h-screen bg-canvas">
      <TopBar route="landing" />
      <main id="main" tabIndex={-1} className="outline-none">
        {/* Hero: the claim, four facts, and the product itself */}
        <section className="bg-canvas">
          <div className="mx-auto max-w-7xl px-4 pt-12 sm:px-8 lg:pt-16">
            <p className="eyebrow">{t("land.kicker")}</p>
            <div className="mt-4 grid gap-10 lg:grid-cols-12">
              <div className="lg:col-span-7">
                <h1 className="display text-[44px] text-ink sm:text-[64px] lg:text-[76px]">{t("land.title")}</h1>
                <p className="mt-6 max-w-2xl text-[17px] leading-relaxed text-ink/85">{t("land.lead")}</p>
                <div className="mt-8 flex flex-wrap gap-3">
                  <a href="#/console" className="btn btn-dark px-5 py-2.5 text-[15px] no-underline">{t("land.ctaConsole")} →</a>
                  <a href="#/field" className="btn btn-secondary px-5 py-2.5 text-[15px] no-underline">{t("land.ctaField")}</a>
                </div>
              </div>
              <div className="self-end lg:col-span-5">
              <dl className="border-t border-ink">
                {FACTS.map(([k, v]) => (
                  <div key={k} className="grid grid-cols-[6.5rem_1fr] gap-3 border-b border-line py-3 text-[14.5px]">
                    <dt className="eyebrow pt-0.5">{t(k)}</dt>
                    <dd className="leading-snug text-ink">{t(v)}</dd>
                  </div>
                ))}
              </dl>
              <p className="pt-3 text-[12.5px] leading-relaxed text-muted">{t("land.heroDisclosure")}</p>
              </div>
            </div>
          </div>
          <figure className="mx-auto mt-12 max-w-7xl px-4 pb-14 sm:px-8 lg:pb-20">
            <div className="border border-ink bg-white p-1 shadow-[8px_8px_0_#12171e]">
              <picture>
                {/* WebP where supported: about half the JPEG, and a 720 px copy for phones. */}
                <source type="image/webp" srcSet="/images/console-720.webp 720w, /images/console.webp 1440w"
                  sizes="(min-width: 1280px) 1248px, calc(100vw - 2rem)" />
                <img src="/images/console.jpg" width={1440} height={900} alt={t("land.shotAlt")} className="block h-auto w-full" loading="eager" decoding="async" />
              </picture>
            </div>
            <figcaption className="mt-4 max-w-3xl text-[12.5px] text-muted">{t("land.shotCaption")}</figcaption>
          </figure>
        </section>

        {/* Why fixed priorities fail */}
        <Section id="why-h" n={1} eyebrow={t("land.whyEyebrow")} title={t("land.whyTitle")} tone="white">
          <div className="grid gap-8 md:grid-cols-2">
            {[false, true].map((access) => (
              <figure key={String(access)} className="min-w-0">
                <div className={`border-t-[3px] ${access ? "border-accent" : "border-ink"} pt-3`}>
                  <h3 className="text-[17px] font-semibold text-ink">{access ? t("land.whyAccess") : t("land.whyFixed")}</h3>
                  <p className="mt-1 text-[14.5px] leading-relaxed text-muted">{access ? t("land.whyAccessBody") : t("land.whyFixedBody")}</p>
                </div>
                <div className="mt-4"><OrderDiagram access={access} /></div>
              </figure>
            ))}
          </div>
          <p className="mt-5 text-[12.5px] text-muted">{t("land.whyNote")}</p>
        </Section>

        {/* Problem and documented context */}
        <Section id="problem-h" n={2} eyebrow={t("land.problemEyebrow")} title={t("land.problemTitle")}>
          <div className="grid gap-10 lg:grid-cols-12">
            <div className="space-y-4 text-[16px] leading-relaxed text-ink lg:col-span-6">
              <p>{t("land.problem1")}</p>
              <p>{t("land.problem2")}</p>
            </div>
            <figure className="lg:col-span-6">
              <p className="eyebrow">{t("land.caseEyebrow")}</p>
              <blockquote className="mt-3 border-l-[3px] border-ink pl-5 text-[19px] leading-relaxed text-ink">{t("land.case")}</blockquote>
              <figcaption className="mt-3 pl-5 text-xs text-muted">{t("land.caseSource")}</figcaption>
              <p className="mt-5 pl-5 text-[13px] leading-relaxed text-muted">{t("land.caseDistinct")}</p>
            </figure>
          </div>
        </Section>

        {/* Results generated from the simulator */}
        <Section id="res-h" n={3} eyebrow={t("land.resEyebrow")} title={t("land.resTitle")} tone="white">
          <p className="max-w-3xl text-[15px] leading-relaxed text-muted">{t("land.resIntro")}</p>
          <div className="mt-6 overflow-x-auto border-y border-ink">
            <table className="data-table min-w-[760px]" data-testid="results-table">
              <thead>
                <tr>
                  <th>{t("land.resScenario")}</th><th>{t("land.resRoads")}</th><th>{t("land.resBaseline")}</th>
                  <th>{t("land.resGreedy")}</th><th>{t("land.resSnow")}</th><th>{t("land.resReading")}</th>
                </tr>
              </thead>
              <tbody>
                {results.scenarios.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <span className="block font-medium text-ink">{r.title}</span>
                      <span className="seg text-[11.5px] text-muted">{r.id}</span>
                    </td>
                    <td className="text-xs">{tk(`land.geo.${r.geometry}`, r.geometry)}</td>
                    <ResultCell m={r.baseline} />
                    <ResultCell m={r.greedy} />
                    <ResultCell m={r.snowcare} strong />
                    <td><span className={`tag ${OUTCOME_TONE[r.outcome]}`}>{tk(`land.out.${r.outcome}`, r.outcome)}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-4 max-w-4xl text-[12.5px] leading-relaxed text-muted">{t("land.resFoot")}</p>
          <div className="mt-8 max-w-4xl border-l-[3px] border-ink pl-5" data-testid="optimality">
            <h3 className="text-[15px] font-semibold text-ink">{t("land.optTitle")}</h3>
            <p className="mt-2 text-[14px] leading-relaxed text-ink">
              {t("land.opt", {
                n: optimality.scored,
                la: optimality.optimal.lookahead,
                g: optimality.optimal.greedy,
                b: optimality.optimal.baseline,
                worst: `${Math.round(optimality.worst_share.lookahead * 100)}%`,
              })}
              {optimality.kupwara_1m_snowcare_optimal ? ` ${t("land.optK")}` : ""}
            </p>
            <p className="mt-2 text-[12.5px] leading-relaxed text-muted">
              {t("land.optLimit")}{" "}
              <a className="link" href={`${REPO}/blob/main/docs/OPTIMALITY.md`} target="_blank" rel="noreferrer">{t("land.optLink")}</a>
            </p>
          </div>
        </Section>

        {/* How it works */}
        <Section id="how-h" n={4} eyebrow={t("land.howEyebrow")} title={t("land.howTitle")}>
          <ol className="grid border-t border-line sm:grid-cols-2 lg:grid-cols-3">
            {STEPS.map(([title, body], i) => (
              <li key={title} className="border-b border-line py-6 sm:pr-8">
                <span className="seg text-[28px] font-semibold leading-none text-muted">{String(i + 1).padStart(2, "0")}</span>
                <h3 className="mt-2 text-[16px] font-semibold text-ink">{t(title)}</h3>
                <p className="mt-1.5 text-[14px] leading-relaxed text-muted">{t(body)}</p>
              </li>
            ))}
          </ol>
        </Section>

        {/* Data and provenance */}
        <Section id="data-h" n={5} eyebrow={t("land.dataEyebrow")} title={t("land.dataTitle")} tone="white">
          <dl className="border-t border-ink">
            {DATA.map(([k, v]) => (
              <div key={k} className="grid gap-1 border-b border-line py-4 md:grid-cols-12 md:gap-8">
                <dt className="font-semibold text-ink md:col-span-3">{t(k)}</dt>
                <dd className="text-[14.5px] leading-relaxed text-muted md:col-span-9">{t(v)}</dd>
              </div>
            ))}
          </dl>
        </Section>

        {/* Capabilities */}
        <Section id="caps-h" n={6} eyebrow={t("land.capsEyebrow")} title={t("land.capsTitle")}>
          <dl className="grid gap-x-12 md:grid-cols-2">
            {CAPS.map(([title, body]) => (
              <div key={title} className="border-t border-line py-5">
                <dt className="font-semibold text-ink">{t(title)}</dt>
                <dd className="mt-1.5 text-[14px] leading-relaxed text-muted">{t(body)}</dd>
              </div>
            ))}
          </dl>
        </Section>

        {/* Transparency */}
        <Section id="honest-h" n={7} eyebrow={t("land.honestEyebrow")} title={t("land.honestTitle")} tone="white">
          <div className="grid gap-10 lg:grid-cols-2">
            {([["land.isTitle", ["land.is1", "land.is2", "land.is3", "land.is4"], "bg-ink"], ["land.notTitle", ["land.not1", "land.not2", "land.not3", "land.not4", "land.not5"], "bg-critical"]] as [Key, Key[], string][]).map(([title, items, dot]) => (
              <div key={title} className="border-t-2 border-ink pt-3">
                <h3 className="text-[17px] font-semibold">{t(title)}</h3>
                <ul className="mt-3 divide-y divide-line text-[14.5px] leading-relaxed">
                  {items.map((k) => <li key={k} className="flex gap-3 py-2.5"><span aria-hidden className={`mt-2 h-1.5 w-1.5 shrink-0 ${dot}`} />{t(k)}</li>)}
                </ul>
              </div>
            ))}
          </div>
          <p className="mt-8 text-[13px] text-muted">
            {t("land.limitsLink")} <a className="link" href={`${REPO}#limitations-and-what-was-done-about-them`} target="_blank" rel="noreferrer">{t("land.limitsAnchor")}</a>
          </p>
        </Section>

        {/* Final call to action */}
        <section className="bg-navy text-white">
          <div className="mx-auto flex max-w-7xl flex-col items-start gap-6 px-4 py-14 sm:px-8 md:flex-row md:items-end md:justify-between">
            <div>
              <h2 className="display text-[32px] sm:text-[40px]">{t("land.finalTitle")}</h2>
              <p className="mt-2 max-w-2xl text-white/80">{t("land.finalBody")}</p>
            </div>
            <div className="flex flex-wrap gap-3">
              <a href="#/console" className="btn bg-white px-5 py-2.5 text-[15px] text-navy no-underline hover:bg-white/90">{t("land.ctaConsole")} →</a>
              <a href="#/field" className="btn btn-on-dark px-5 py-2.5 text-[15px] no-underline">{t("land.ctaField")}</a>
            </div>
          </div>
        </section>
      </main>
      <footer className="border-t border-line bg-canvas">
        <div className="mx-auto flex max-w-7xl flex-wrap gap-x-6 gap-y-2 px-4 py-6 text-xs text-muted sm:px-8">
          <span>{t("land.footer1")}</span>
          <span>{t("land.footer2")}</span>
          <a className="link" href={REPO} target="_blank" rel="noreferrer">{t("land.source")}</a>
        </div>
      </footer>
    </div>
  );
}
