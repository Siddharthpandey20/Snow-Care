// Field links: how a phone opens one operation from a link or QR code the control room shared.
//
// The link is `<origin>/#/field?op=<operation>&k=<key>`. The key is in the URL fragment, which browsers never
// send to a server, and it is removed from the address bar as soon as the page has read it. It is kept on the
// device (localStorage) so the field page reopens, and queued reports sync, after a reload or with no signal.
// The server checks the key on every request; the device only remembers it.

const STORE = "snowcare.fieldLinks";
const CURRENT = "snowcare.fieldLinkCurrent";
const OP = /^[A-Za-z0-9_-]{1,64}$/;
const KEY = /^[0-9a-f]{8}\.[A-Za-z0-9_-]{43}$/;

export interface StoredLink {
  op: string;
  key: string;
  label?: string;
  expires_at?: string;
  /** Set when the server refused the key (expired, revoked, invalid); the key is then no longer sent. */
  refused?: string;
}

function hashParams(hash: string): URLSearchParams {
  const i = hash.indexOf("?");
  return new URLSearchParams(i >= 0 ? hash.slice(i + 1) : "");
}

/** The operation and key in a field link, if this location is one and both look valid. */
export function linkFromLocation(loc: Pick<Location, "hash">): { op: string; key: string } | null {
  const p = hashParams(loc.hash);
  const op = p.get("op");
  const key = p.get("k");
  if (!op || !key || !OP.test(op) || !KEY.test(key)) return null;
  return { op, key };
}

/** The shareable link for an operation and a key. */
export function buildLink(origin: string, op: string, key: string): string {
  return `${origin.replace(/\/$/, "")}/#/field?op=${encodeURIComponent(op)}&k=${encodeURIComponent(key)}`;
}

/** The fragment to show once the key has been read: the operation stays, the key goes. */
export function scrubbedHash(op: string): string {
  return `#/field?op=${encodeURIComponent(op)}`;
}

function readAll(storage: Storage): Record<string, StoredLink> {
  try {
    const v = JSON.parse(storage.getItem(STORE) ?? "{}") as Record<string, StoredLink>;
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

function writeAll(storage: Storage, all: Record<string, StoredLink>) {
  try {
    storage.setItem(STORE, JSON.stringify(all));
  } catch { /* storage full or blocked: the link still works for this page view */ }
}

export function rememberLink(link: StoredLink, storage: Storage = localStorage) {
  const all = readAll(storage);
  all[link.op] = { ...all[link.op], ...link, refused: link.refused };
  writeAll(storage, all);
  try { storage.setItem(CURRENT, link.op); } catch { /* ignore */ }
}

export function storedLink(op: string, storage: Storage = localStorage): StoredLink | null {
  return readAll(storage)[op] ?? null;
}

/** The key to send for an operation, unless the server has already refused it. */
export function keyFor(op: string, storage: Storage = localStorage): string | null {
  const l = readAll(storage)[op];
  return l && !l.refused ? l.key : null;
}

export function markRefused(op: string, code: string, storage: Storage = localStorage) {
  const all = readAll(storage);
  if (all[op]) {
    all[op] = { ...all[op], refused: code };
    writeAll(storage, all);
  }
}

/** The operation this phone last opened from a field link, if any. */
export function currentLink(storage: Storage = localStorage): StoredLink | null {
  try {
    const op = storage.getItem(CURRENT);
    return op ? readAll(storage)[op] ?? null : null;
  } catch {
    return null;
  }
}

/** Forget an operation's key on this device (queued reports are kept). */
export function forgetLink(op: string, storage: Storage = localStorage) {
  const all = readAll(storage);
  delete all[op];
  writeAll(storage, all);
  try {
    if (storage.getItem(CURRENT) === op) storage.removeItem(CURRENT);
  } catch { /* ignore */ }
}

export const LINK_REFUSALS = ["field_link_required", "field_link_invalid", "field_link_expired", "field_link_revoked"] as const;
export function isLinkRefusal(code: string): boolean {
  return (LINK_REFUSALS as readonly string[]).includes(code);
}
