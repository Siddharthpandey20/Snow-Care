import { attentionItems } from "./attention";
import type { T } from "./explain";
import { duration, simTime } from "./format";
import type { Recommendations, SessionView } from "./types";

/**
 * A plain-text situation summary to paste into SMS or a messaging group, where a dashboard cannot be opened.
 * Built only from the operation state and the planner's output already on screen; requirement IDs and place
 * names only, never personal data. Labelled simulated when the operation is.
 */
export function textSummary(
  i18n: Pick<T, "t" | "tn" | "tk">, session: SessionView, recs: Recommendations | null, pending: number, at: string,
  /** SMS: only critical/high cut-off patients, counts for the rest, at most three waiting items. */
  short = false,
): string {
  const { t, tn, tk } = i18n;
  const sc = session.scenario;
  const place = (id: string) => sc.nodes.find((n) => n.id === id)?.name ?? id;
  const fac = (id: string) => sc.facilities.find((f) => f.id === id)?.name ?? id;
  const urg = (u: string) => tk(`urgency.${u}`, u).toLowerCase();
  const clocks = session.machines.filter((m) => m.available).map((m) => m.clock_min);
  const now = clocks.length ? Math.min(...clocks) : 0;
  const rank: Record<string, number> = { critical: 0, high: 1, moderate: 2 };
  const order = <A extends { urgency: string; deadline_min: number }>(xs: A[]) =>
    [...xs].sort((a, b) => rank[a.urgency] - rank[b.urgency] || a.deadline_min - b.deadline_min);

  const lines: string[] = [];
  lines.push(short
    ? `SnowCare · ${t("sum.version", { v: session.version })} · ${simTime(now)}${session.simulated ? ` · ${t("sum.simulated")}` : ""}`
    : `SnowCare · ${sc.meta.title} · ${t("sum.version", { v: session.version })} · ${at}${session.simulated ? ` · ${t("sum.simulated")}` : ""}`);
  if (!short) lines.push(t("sum.clock", { clock: simTime(now) }));

  const cut = order(session.access.filter((a) => !a.accessible));
  const urgent = cut.filter((a) => a.urgency !== "moderate").length;
  if (!short) lines.push("");
  lines.push(cut.length ? t("sum.cutHead", { n: cut.length, u: urgent }) : t("sum.noneCut"));
  const listed = short ? cut.filter((a) => a.urgency !== "moderate") : cut;
  for (const a of listed) {
    const c = session.cutoff?.[a.requirement_id];
    let why = t("access.noRoute");
    if (c?.kind === "blocked") {
      why = `${tn("sum.blocked", c.blocked.length)}${c.work_min != null ? `, ${t("sum.work", { dur: duration(c.work_min) })}` : ""}`;
      if (c.work_min != null && c.work_min > a.deadline_min - now) why += `; ${t("sum.tooLate")}`;
    } else if (c?.kind === "being_cleared") {
      why = c.opens_at_min != null ? t("sum.opens", { at: simTime(c.opens_at_min) }) : t("cut.beingNoTime");
    } else if (c?.kind === "unknown") {
      why = t("sum.check", { ids: c.unknown.join(", ") });
    } else if (c?.kind === "no_road") {
      why = t("sum.noRoad");
    }
    lines.push(short
      ? `- ${a.requirement_id} ${urg(a.urgency)} ${place(a.origin_node)}, ${t("sum.deadline", { d: simTime(a.deadline_min) })}: ${why}`
      : `- ${a.requirement_id} ${urg(a.urgency)}, ${place(a.origin_node)} → ${fac(a.facility_id)}, ${t("sum.deadline", { d: simTime(a.deadline_min) })}: ${why}`);
  }
  if (listed.length < cut.length) lines.push(tn("sum.moreModerate", cut.length - listed.length));

  const back = order(session.access.filter((a) => a.accessible && !a.initially_accessible));
  if (back.length && short) {
    lines.push("");
    lines.push(`${t("sum.backHead", { n: back.length })} ${back.map((a) => a.requirement_id).join(", ")}`);
  } else if (back.length) {
    lines.push("");
    lines.push(t("sum.backHead", { n: back.length }));
    for (const a of back) {
      lines.push(`- ${a.requirement_id} ${urg(a.urgency)}, ${place(a.origin_node)} → ${fac(a.facility_id)}: ${t("sum.back", {
        since: simTime(a.access_time_min), travel: duration(a.patient_travel_min), arrive: simTime(a.arrival_min),
      })} ${a.meets_deadline ? t("access.onTime") : t("access.late")}`);
    }
  }

  const items = attentionItems(i18n, session, recs, pending).filter((x) => x.key !== "pending").slice(0, short ? 3 : undefined);
  if (items.length) {
    lines.push("");
    lines.push(t("sum.needsHead"));
    for (const x of items) lines.push(`- ${x.text}`);
  }
  if (!short) {
    lines.push("");
    lines.push(t("sum.footer"));
  }
  const out = lines.join("\n");
  // SMS: one character outside the GSM 03.38 alphabet sends the whole message as UCS-2, 70 characters per part
  // instead of 160. Typographic characters from the console's wording are swapped for plain ones.
  return short ? out.replace(/ · /g, ", ").replace(/→/g, "->").replace(/[–—]/g, "-").replace(/…/g, "...").replace(/[‘’]/g, "'").replace(/[“”]/g, '"') : out;
}

const GSM_BASIC = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXTENSION = "^{}\\[~]|€\f";

/**
 * How many SMS parts a text needs, as phones split it: GSM 03.38 (7-bit) when every character is in that alphabet
 * (extension characters count twice), 160 characters in one part or 153 per part when longer; otherwise UCS-2, 70
 * in one part or 67 per part (Devanagari is always UCS-2).
 */
export function smsParts(text: string): { parts: number; encoding: "gsm7" | "ucs2" } {
  let units = 0;
  for (const ch of text) {
    if (GSM_BASIC.includes(ch)) units += 1;
    else if (GSM_EXTENSION.includes(ch)) units += 2;
    else {
      const n = text.length; // UTF-16 code units
      return { parts: n <= 70 ? 1 : Math.ceil(n / 67), encoding: "ucs2" };
    }
  }
  return { parts: units <= 160 ? 1 : Math.ceil(units / 153), encoding: "gsm7" };
}
