import app from "./app";
import assumptions from "./assumptions";
import auth from "./auth";
import common from "./common";
import compare from "./compare";
import explain from "./explain";
import field from "./field";
import landing from "./landing";
import map from "./map";
import panels from "./panels";
import rec from "./rec";
import report from "./report";
import setup from "./setup";
import share from "./share";

const sections = [common, explain, app, rec, panels, map, field, compare, assumptions, setup, landing, report, auth, share];

type EnOf<S> = S extends { en: infer E } ? E : never;
type Union = EnOf<(typeof sections)[number]>;
type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never;
type All = UnionToIntersection<Union>;

export type Key = keyof All & string;
export type Lang = "en" | "hi";
export type PluralBase = { [K in Key]: K extends `${infer B}_other` ? B : never }[Key];

export const messages: Record<Lang, Record<Key, string>> = {
  en: Object.assign({}, ...sections.map((s) => s.en)),
  hi: Object.assign({}, ...sections.map((s) => s.hi)),
};

/** For tests: every section's keys, to detect a key defined twice. */
export const sectionKeys: string[][] = sections.map((s) => Object.keys(s.en));
