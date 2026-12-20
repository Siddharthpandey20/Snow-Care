import { describe, expect, it } from "vitest";
import { buildLink, currentLink, forgetLink, isLinkRefusal, keyFor, linkFromLocation, markRefused, rememberLink, scrubbedHash, storedLink } from "./fieldLink";

class MemStorage implements Storage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  clear() { this.m.clear(); }
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  removeItem(k: string) { this.m.delete(k); }
  setItem(k: string, v: string) { this.m.set(k, v); }
}

const KEY = "0a1b2c3d." + "x".repeat(43);

describe("field links", () => {
  it("round-trips a link through the URL fragment", () => {
    const url = buildLink("https://d123.cloudfront.net/", "abc123def4567890", KEY);
    expect(url).toBe(`https://d123.cloudfront.net/#/field?op=abc123def4567890&k=${KEY}`);
    const u = new URL(url);
    expect(u.search).toBe(""); // nothing in the query string, which servers and logs would see
    expect(linkFromLocation({ hash: u.hash })).toEqual({ op: "abc123def4567890", key: KEY });
  });

  it("ignores malformed links", () => {
    expect(linkFromLocation({ hash: "#/field?op=abc" })).toBeNull();
    expect(linkFromLocation({ hash: "#/field?op=abc&k=short" })).toBeNull();
    expect(linkFromLocation({ hash: `#/field?op=a%2Fb&k=${KEY}` })).toBeNull();
    expect(linkFromLocation({ hash: "#/field" })).toBeNull();
  });

  it("removes the key from the address bar but keeps the operation", () => {
    expect(scrubbedHash("abc")).toBe("#/field?op=abc");
    expect(linkFromLocation({ hash: scrubbedHash("abc") })).toBeNull();
  });

  it("remembers keys per operation, stops sending refused ones and forgets on request", () => {
    const s = new MemStorage();
    rememberLink({ op: "A", key: KEY, label: "Crew 7" }, s);
    rememberLink({ op: "B", key: KEY.replace("0a", "ff") }, s);
    expect(keyFor("A", s)).toBe(KEY);
    expect(currentLink(s)?.op).toBe("B");
    markRefused("A", "field_link_revoked", s);
    expect(keyFor("A", s)).toBeNull();
    expect(storedLink("A", s)?.refused).toBe("field_link_revoked");
    // A new link for the same operation replaces the refused one.
    rememberLink({ op: "A", key: KEY.replace("0a", "11") }, s);
    expect(keyFor("A", s)).toBe(KEY.replace("0a", "11"));
    expect(currentLink(s)?.op).toBe("A");
    forgetLink("A", s);
    expect(keyFor("A", s)).toBeNull();
    expect(currentLink(s)).toBeNull();
    expect(keyFor("B", s)).not.toBeNull();
  });

  it("recognises the server's refusal codes", () => {
    expect(isLinkRefusal("field_link_expired")).toBe(true);
    expect(isLinkRefusal("auth_required")).toBe(false);
  });
});
