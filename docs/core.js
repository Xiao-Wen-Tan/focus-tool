// Pure logic for the phone web app. No DOM here, so Node tests can run it.
// This is a port of focus_core.py (the desktop's reference code). The shared files in
// tests/vectors/ are the spec for both languages; when in doubt, Python is right.
//
// Dates are plain "YYYY-MM-DD" strings. "Naive" times are local wall-clock times in the
// planner's time zone written without a zone, like Python's datetime.isoformat().

export const STATE_VERSION = 6; // 4 adds deadline times and folder notes, 5 the priority tag, 6 the "Task at hand"
// notes and the tag on finished tasks; 3 to 5 still load
export const EPOCH = "1970-01-01T00:00:00.000Z";
export const NS = "212d6585-c191-5e24-9304-4a619852c6c3"; // same fixed namespace as focus_core.NS
export const WEEKDAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export const TOMBSTONE_DAYS = 60;
export const PRIORITIES = ["high", "med", "low"]; // the priority tag, most important first; "med" is the default
export const NO_FOLDER = "\u0000none"; // a folder filter that shows only the tasks without a folder
export const DEFAULT_CHECKPOINTS = [0.5, 0.9, 1.0];
const WORKDAY = ["09:00-12:00", "13:30-18:00"];
const WEEKEND = ["10:00-12:30"];
export const DEFAULT_PLANNER = Object.freeze({
  tz: "America/Chicago",
  buffer_business_days: 2,
  windows: Object.fromEntries(WEEKDAY_KEYS.map((k) => [k, k === "sat" || k === "sun" ? [...WEEKEND] : [...WORKDAY]])),
  updated_at: EPOCH,
});

const TASK_FIELDS = ["name", "estimate_min", "details", "spent_s", "deadline", "target", "folder", "repeat", "last_done",
  "deadline_time", "priority"];
const TASK_DEFAULTS = { details: "", spent_s: 0, deadline: null, target: null, folder: null, repeat: null, last_done: null,
  deadline_time: null, priority: "med" };
const DONE_FIELDS = ["name", "estimate_min", "actual_min", "finished_at", "details", "deadline", "target", "folder",
  "deadline_time", "priority"];

export class VersionError extends Error {
  constructor(version) {
    super(version < STATE_VERSION
      ? "This list was saved by an older Focus Tool. Open the desktop app once so it can update the file."
      : "This list was saved by a newer Focus Tool. Reload this page to get the newest version.");
    this.version = version;
  }
}

// ---------------------------------------------------------------- small helpers

export function clone(x) {
  return x === undefined ? undefined : JSON.parse(JSON.stringify(x));
}

function sortKeysDeep(x) {
  if (Array.isArray(x)) return x.map(sortKeysDeep);
  if (x && typeof x === "object") {
    const out = {};
    for (const k of Object.keys(x).sort()) out[k] = sortKeysDeep(x[k]);
    return out;
  }
  return x;
}

/** Stable JSON text used to break ties. Same as focus_core.canonical: sorted keys, no spaces,
 * non-ASCII kept, and whole numbers written without ".0" (JavaScript does that by itself). */
export function canonical(x) {
  return JSON.stringify(sortKeysDeep(x));
}

/** Deep equality of JSON values, ignoring key order (like Python's == on dicts and lists). */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
}

/** Python's round(): halves go to the even neighbour (round(2.5) == 2). */
export function roundHalfEven(x) {
  const f = Math.floor(x);
  const diff = x - f;
  if (diff > 0.5) return f + 1;
  if (diff < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cmpTuple(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i], y = b[i];
    if (Array.isArray(x)) {
      const c = cmpTuple(x, y);
      if (c) return c;
    } else if (x < y) return -1;
    else if (x > y) return 1;
  }
  return a.length - b.length;
}

export function nowIso(d = new Date()) {
  return d.toISOString();
}

export function newId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID().replace(/-/g, "");
  }
  let s = "";
  for (let i = 0; i < 32; i++) s += Math.floor(Math.random() * 16).toString(16);
  return s;
}

// ---------------------------------------------------------------- uuid5 (SHA-1), sync and dependency free

function sha1(bytes) {
  const ml = bytes.length * 8;
  const withPad = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  withPad.set(bytes);
  withPad[bytes.length] = 0x80;
  const dv = new DataView(withPad.buffer);
  dv.setUint32(withPad.length - 8, Math.floor(ml / 2 ** 32));
  dv.setUint32(withPad.length - 4, ml >>> 0);
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);
  for (let off = 0; off < withPad.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 80; i++) {
      const v = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = (v << 1) | (v >>> 31);
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      let f, k;
      if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
      else { f = b ^ c ^ d; k = 0xca62c1d6; }
      const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) >>> 0;
      e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = t;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  const out = new Uint8Array(20);
  const odv = new DataView(out.buffer);
  [h0, h1, h2, h3, h4].forEach((h, i) => odv.setUint32(i * 4, h));
  return out;
}

/** Python's uuid.uuid5(namespace, name).hex */
export function uuid5Hex(namespace, name) {
  const ns = namespace.replace(/-/g, "");
  const nsBytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) nsBytes[i] = parseInt(ns.slice(i * 2, i * 2 + 2), 16);
  const nameBytes = new TextEncoder().encode(name);
  const all = new Uint8Array(16 + nameBytes.length);
  all.set(nsBytes);
  all.set(nameBytes, 16);
  const h = sha1(all).slice(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  return Array.from(h, (b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------- dates (strings "YYYY-MM-DD")

function dayToUtc(day) {
  const [y, m, d] = day.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function utcToDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(day, n) {
  return utcToDay(dayToUtc(day) + n * 86400000);
}

export function daysBetween(a, b) {
  return Math.round((dayToUtc(b) - dayToUtc(a)) / 86400000);
}

/** 0 = Monday ... 6 = Sunday, like Python's date.weekday(). */
export function weekday(day) {
  return (new Date(dayToUtc(day)).getUTCDay() + 6) % 7;
}

export function weekdayKey(day) {
  return WEEKDAY_KEYS[weekday(day)];
}

/** `day` minus `bufferDays` working days (Mon to Fri): Fri -> Wed, Mon -> Thu, Sat or Sun -> Thu. */
export function finishBy(day, bufferDays = 2) {
  let left = Math.trunc(bufferDays);
  let d = day;
  while (left > 0) {
    d = addDays(d, -1);
    if (weekday(d) < 5) left -= 1;
  }
  return d;
}

// ---------------------------------------------------------------- local time in the planner's zone

/** Wall-clock parts of `date` in time zone `tz` (falls back to the device's zone). */
export function zonedParts(date = new Date(), tz = DEFAULT_PLANNER.tz) {
  let p = null;
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    p = {};
    for (const part of fmt.formatToParts(date)) p[part.type] = part.value;
  } catch {
    p = null;
  }
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  const parts = p
    ? { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second }
    : { y: date.getFullYear(), mo: date.getMonth() + 1, d: date.getDate(), h: date.getHours(), mi: date.getMinutes(), s: date.getSeconds() };
  const ms = date.getMilliseconds();
  const day = `${parts.y}-${pad(parts.mo)}-${pad(parts.d)}`;
  return {
    day,
    hhmm: `${pad(parts.h)}:${pad(parts.mi)}`,
    // Python's datetime.isoformat() with microseconds; read back by datetime.fromisoformat on the desktop.
    naive: `${day}T${pad(parts.h)}:${pad(parts.mi)}:${pad(parts.s)}.${pad(ms * 1000, 6)}`,
    minutes: parts.h * 60 + parts.mi + (parts.s + ms / 1000) / 60,
  };
}

/** Milliseconds on a fake clock where a naive local time is read as if it were UTC. Differences
 * between two such values are wall-clock differences, the same as subtracting Python naive datetimes. */
export function naiveMs(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?/.exec(text || "");
  if (!m) return NaN;
  const frac = m[7] ? Number((m[7] + "000000").slice(0, 6)) / 1000 : 0;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) + frac;
}

// ---------------------------------------------------------------- the document

function defaultTimer() {
  return {
    task: null, task_id: null, estimate_min: 0, running: false, paused: false, started_at: null,
    banked_s: 0, fired: [], checkpoints: [...DEFAULT_CHECKPOINTS], updated_at: EPOCH,
  };
}

function fillTask(x) {
  const out = { id: x.id || newId(), name: x.name, estimate_min: x.estimate_min };
  for (const k of TASK_FIELDS.slice(2)) out[k] = x[k] === undefined ? clone(TASK_DEFAULTS[k]) : clone(x[k]);
  out.updated_at = x.updated_at || EPOCH;
  return out;
}

function fillDone(x) {
  const out = { id: x.id || newId() };
  for (const k of DONE_FIELDS) {
    out[k] = x[k] === undefined ? (k === "details" || k === "finished_at" ? "" : k === "priority" ? "med" : null) : clone(x[k]);
  }
  out.updated_at = x.updated_at || EPOCH;
  return out;
}

function fillNotes(x) {
  const out = {};
  if (!x || typeof x !== "object" || Array.isArray(x)) return out;
  for (const [path, v] of Object.entries(x)) {
    if (v && typeof v === "object") out[path] = { text: v.text || "", updated_at: v.updated_at || EPOCH };
  }
  return out;
}

function fillProgress(x) {
  const folder = x.folder ?? null, at = x.at || "", text = x.text || "";
  return { id: x.id || uuid5Hex(NS, `note:${folder ?? ""}#${at}#${text}`), folder, at, text, updated_at: x.updated_at || EPOCH };
}

function fillAtHand(x) {
  const at = x.at || "", text = x.text || "";
  return { id: x.id || uuid5Hex(NS, `hand:${at}#${text}`), at, text, updated_at: x.updated_at || EPOCH };
}

/** An empty version 6 document. */
export function emptyDoc() {
  return normalizeDoc({ version: STATE_VERSION });
}

/** A complete version 6 document with every missing field filled in (a new copy). Versions 3 to 5 also load.
 * Unlike Python's migrate_doc, older versions are refused: the desktop updates them. */
export function normalizeDoc(d) {
  if (!d || typeof d !== "object") throw new Error("The list file is not a JSON object.");
  const version = d.version === undefined ? 1 : Number(d.version);
  if (d.version === null || typeof d.version === "boolean" || !Number.isFinite(version)) {
    throw new Error(`The list file has an unreadable version (${d.version}).`);
  }
  const v = Math.trunc(version);
  if (v !== STATE_VERSION && v !== 5 && v !== 4 && v !== 3) throw new VersionError(v);
  const timer = Object.assign(defaultTimer(), clone(d.timer || {}));
  timer.updated_at = timer.updated_at || EPOCH;
  const planner = d.planner ? clone(d.planner) : clone(DEFAULT_PLANNER);
  if (planner.updated_at === undefined) planner.updated_at = EPOCH;
  return {
    version: STATE_VERSION,
    plan: { tasks: ((d.plan && d.plan.tasks) || []).map(fillTask) },
    order_updated_at: d.order_updated_at || EPOCH,
    folders: [...(d.folders || [])],
    folders_updated_at: d.folders_updated_at || EPOCH,
    current_index: Math.trunc(Number(d.current_index || 0)),
    timer,
    done: (d.done || []).map(fillDone),
    deleted: { ...(d.deleted || {}) },
    planner,
    geometry: d.geometry === undefined ? null : clone(d.geometry),
    folder_notes: fillNotes(d.folder_notes),
    progress: (Array.isArray(d.progress) ? d.progress : []).filter((x) => x && typeof x === "object").map(fillProgress),
    at_hand: (Array.isArray(d.at_hand) ? d.at_hand : []).filter((x) => x && typeof x === "object").map(fillAtHand),
  };
}

// ---------------------------------------------------------------- merge and stamp (same rules as focus_core.py)

function stampOf(x, key) {
  return x[key] || EPOCH;
}

/** The one of two versions with the larger stamp; equal stamps: the larger canonical text. */
function newer(x, y, key = "updated_at") {
  return cmpTuple([stampOf(x, key), canonical(x)], [stampOf(y, key), canonical(y)]) >= 0 ? x : y;
}

function unionById(xs, ys) {
  const out = new Map();
  for (const item of [...xs, ...ys]) {
    const have = out.get(item.id);
    out.set(item.id, have === undefined ? item : newer(have, item));
  }
  return out;
}

function withParents(path) {
  const parts = path.split("/");
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

function idleTimer(timer) {
  return { ...timer, running: false, paused: false, started_at: null, banked_s: 0, task: null, task_id: null };
}

/** Combine two copies of the list. mergeDocs(a, b) equals mergeDocs(b, a), and merging a result with
 * itself changes nothing. Deletions win over edits; otherwise the newer stamp wins per item. */
export function mergeDocs(a0, b0) {
  const a = normalizeDoc(a0), b = normalizeDoc(b0);
  const deleted = { ...a.deleted };
  for (const [k, v] of Object.entries(b.deleted)) {
    const have = deleted[k] === undefined ? v : deleted[k];
    deleted[k] = v > have ? v : have;
  }
  const doneById = unionById(a.done, b.done);
  const done = [...doneById.entries()].filter(([i]) => !(i in deleted)).map(([, d]) => d)
    .sort((x, y) => cmpTuple([x.finished_at, x.id], [y.finished_at, y.id]));
  const doneIds = new Set(done.map((d) => d.id));
  const tasksById = new Map([...unionById(a.plan.tasks, b.plan.tasks).entries()]
    .filter(([i]) => !(i in deleted) && !doneIds.has(i)));
  const aIds = a.plan.tasks.map((t) => t.id), bIds = b.plan.tasks.map((t) => t.id);
  const aWins = cmpTuple([a.order_updated_at, canonical(aIds)], [b.order_updated_at, canonical(bIds)]) >= 0;
  const [win, lose] = aWins ? [aIds, bIds] : [bIds, aIds];
  const winSet = new Set(win);
  const order = [...lose.filter((i) => tasksById.has(i) && !winSet.has(i)), ...win.filter((i) => tasksById.has(i))];
  const tasks = [...new Set(order)].map((i) => tasksById.get(i));
  let timer = clone(newer(a.timer, b.timer));
  if (timer.running && !tasksById.has(timer.task_id)) timer = idleTimer(timer);
  const planner = clone(newer(a.planner, b.planner));
  const fa = { folders: a.folders, folders_updated_at: a.folders_updated_at };
  const fb = { folders: b.folders, folders_updated_at: b.folders_updated_at };
  const folders = [...newer(fa, fb, "folders_updated_at").folders];
  const have = new Set(folders);
  const used = new Set();
  for (const t of tasks) if (t.folder) for (const p of withParents(t.folder)) if (!have.has(p)) used.add(p);
  folders.push(...[...used].sort());
  const ids = tasks.map((t) => t.id);
  const ci = timer.task_id != null ? ids.indexOf(timer.task_id) : -1;
  const blank = { text: "", updated_at: EPOCH };
  const notes = {};
  for (const p of [...new Set([...Object.keys(a.folder_notes), ...Object.keys(b.folder_notes)])].sort()) {
    notes[p] = clone(newer(a.folder_notes[p] || blank, b.folder_notes[p] || blank));
  }
  const progress = [...unionById(a.progress, b.progress).entries()].filter(([i]) => !(i in deleted)).map(([, x]) => x)
    .sort((x, y) => cmpTuple([x.at, x.id], [y.at, y.id]));
  const atHand = [...unionById(a.at_hand, b.at_hand).entries()].filter(([i]) => !(i in deleted)).map(([, x]) => x)
    .sort((x, y) => cmpTuple([x.at, x.id], [y.at, y.id]));
  return {
    version: STATE_VERSION,
    plan: { tasks: clone(tasks) },
    order_updated_at: a.order_updated_at > b.order_updated_at ? a.order_updated_at : b.order_updated_at,
    folders,
    folders_updated_at: a.folders_updated_at > b.folders_updated_at ? a.folders_updated_at : b.folders_updated_at,
    current_index: ci >= 0 ? ci : 0,
    timer,
    done: clone(done),
    deleted,
    planner,
    geometry: null,
    folder_notes: notes,
    progress: clone(progress),
    at_hand: clone(atHand),
  };
}

function without(d, keys) {
  const out = {};
  for (const [k, v] of Object.entries(d)) if (!keys.includes(k)) out[k] = v;
  return out;
}

export function isoMinusDays(stamp, days) {
  return new Date(Date.parse(stamp) - days * 86400000).toISOString();
}

/** `cur` (a complete copy is returned) with change stamps set to `now` wherever it differs from
 * `prev`, the last version saved or synced. prev null: only fill in missing fields. */
export function stampChanges(prev, cur0, now) {
  const cur = normalizeDoc(cur0);
  if (prev == null) return cur;
  const p = normalizeDoc(prev);
  const prevTasks = new Map(p.plan.tasks.map((t) => [t.id, t]));
  const prevDone = new Map(p.done.map((d) => [d.id, d]));
  const curTaskIds = cur.plan.tasks.map((t) => t.id);
  const curDoneIds = new Set(cur.done.map((d) => d.id));
  for (const t of cur.plan.tasks) {
    const old = prevTasks.get(t.id);
    if (!old || TASK_FIELDS.some((k) => !deepEqual(t[k], old[k]))) t.updated_at = now;
  }
  for (const d of cur.done) {
    const old = prevDone.get(d.id);
    if (!old || DONE_FIELDS.some((k) => !deepEqual(d[k], old[k]))) d.updated_at = now;
  }
  const curSet = new Set(curTaskIds);
  const both = curTaskIds.filter((i) => prevTasks.has(i));
  const prevOrder = [...prevTasks.keys()].filter((i) => curSet.has(i));
  if (!deepEqual(both, prevOrder) || both.length !== curTaskIds.length) cur.order_updated_at = now;
  for (const i of [...prevTasks.keys(), ...prevDone.keys()]) {
    if (!curSet.has(i) && !curDoneIds.has(i)) cur.deleted[i] = now;
  }
  const ignored = ["fired", "checkpoints", "updated_at"];
  if (!deepEqual(without(cur.timer, ignored), without(p.timer, ignored))) cur.timer.updated_at = now;
  if (!deepEqual(without(cur.planner, ["updated_at"]), without(p.planner, ["updated_at"]))) cur.planner.updated_at = now;
  if (!deepEqual(cur.folders, p.folders)) cur.folders_updated_at = now;
  for (const [path, old] of Object.entries(p.folder_notes)) {
    if (!(path in cur.folder_notes)) cur.folder_notes[path] = { text: "", updated_at: old.updated_at };
  }
  for (const [path, n] of Object.entries(cur.folder_notes)) {
    if (n.text !== (p.folder_notes[path] ? p.folder_notes[path].text : "")) n.updated_at = now;
  }
  const prevNotes = new Map(p.progress.map((x) => [x.id, x]));
  for (const x of cur.progress) {
    const old = prevNotes.get(x.id);
    if (!old || ["folder", "at", "text"].some((k) => x[k] !== old[k])) x.updated_at = now;
  }
  const curNotes = new Set(cur.progress.map((x) => x.id));
  for (const i of prevNotes.keys()) if (!curNotes.has(i)) cur.deleted[i] = now;
  const prevHand = new Map(p.at_hand.map((x) => [x.id, x]));
  for (const x of cur.at_hand) {
    const old = prevHand.get(x.id);
    if (!old || ["at", "text"].some((k) => x[k] !== old[k])) x.updated_at = now;
  }
  const curHand = new Set(cur.at_hand.map((x) => x.id));
  for (const i of prevHand.keys()) if (!curHand.has(i)) cur.deleted[i] = now;
  const cutoff = isoMinusDays(now, TOMBSTONE_DAYS);
  cur.deleted = Object.fromEntries(Object.entries(cur.deleted).filter(([, v]) => v >= cutoff));
  return cur;
}

// ---------------------------------------------------------------- dated and ranked sections

/** An "HH:MM" (24-hour) text as minutes after midnight, or null when missing or not a real time
 * (like focus_core.parse_hm). */
export function parseHm(s) {
  if (typeof s !== "string" || !/^\d{2}:\d{2}$/.test(s)) return null;
  const hh = Number(s.slice(0, 2)), mm = Number(s.slice(3));
  return hh < 24 && mm < 60 ? hh * 60 + mm : null;
}

/** 0 for High, 1 for Medium, 2 for Low. A value this app does not know counts as Medium. */
export function priorityRank(t) {
  const k = PRIORITIES.indexOf(t.priority);
  return k < 0 ? 1 : k;
}

/** High tasks first, then Medium, then Low; list order inside each tag (a stable sort). */
export function byPriority(tasks) {
  return [...tasks].sort((a, b) => priorityRank(a) - priorityRank(b));
}

export function isDated(t) {
  return Boolean(t.deadline || t.target);
}

/** The earlier of a task's deadline and target, or null. */
export function taskDate(t) {
  const ds = [t.deadline, t.target].filter(Boolean);
  return ds.length ? ds.sort()[0] : null;
}

/** [dated, ranked]. Dated: earliest date first, a deadline before a target-only task on the same
 * date, an earlier deadline time first (no time counts as day end), then list order. Without `today`, a
 * repeating task with a deadline is dated by it and one without is ranked. With `today` ("YYYY-MM-DD"), every
 * repeating task is dated by the next day it comes up (nextDueDay), counted as a deadline at the end of that
 * day. Ranked: every other task, High then Medium then Low, list order inside each tag. Like display_sections in
 * focus_core.py. */
export function displaySections(tasks, today = null) {
  const dated = [], ranked = [];
  tasks.forEach((t, i) => {
    const due = today ? nextDueDay(t, today) : null;
    if (due) dated.push([[due, 0, 1440, i], t]);
    else if (isDated(t)) {
      const first = taskDate(t);
      const hm = first === t.deadline ? parseHm(t.deadline_time) : null;
      dated.push([[first, t.deadline ? 0 : 1, hm == null ? 1440 : hm, i], t]);
    } else ranked.push(t);
  });
  return [dated.sort((x, y) => cmpTuple(x[0], y[0])).map((x) => x[1]), byPriority(ranked)];
}

/** [now, undated, upcoming], the three parts of the list on screen. now: tasks dated today or earlier
 * (overdue first), including repeats that come up today. upcoming: tasks dated after today, including repeats
 * resting until a later day. Both ordered by date, a deadline before an aim-only task on the same date, deadline
 * time (no time counts as day end), tag (High, Medium, Low), then list order. undated: every other task, High
 * then Medium then Low, list order inside each tag. Like list_sections in focus_core.py. */
export function listSections(tasks, today) {
  const now = [], upcoming = [], undated = [];
  tasks.forEach((t, i) => {
    const due = nextDueDay(t, today);
    let key;
    if (due) key = [due, 0, 1440, priorityRank(t), i];
    else if (isDated(t)) {
      const first = taskDate(t);
      const hm = first === t.deadline ? parseHm(t.deadline_time) : null;
      key = [first, t.deadline ? 0 : 1, hm == null ? 1440 : hm, priorityRank(t), i];
    } else {
      undated.push(t);
      return;
    }
    (key[0] <= today ? now : upcoming).push([key, t]);
  });
  const order = (xs) => xs.sort((x, y) => cmpTuple(x[0], y[0])).map((x) => x[1]);
  return [order(now), byPriority(undated), order(upcoming)];
}

/** The next day a repeating task comes up ("YYYY-MM-DD"): today when it is due today, else its next day.
 * null for a task that does not repeat, a repeat with no day left before its deadline, or an unreadable rule.
 * Like next_due_day in focus_core.py. */
export function nextDueDay(task, today) {
  if (!task.repeat) return null;
  try {
    return isActive(task, today) ? today : nextActiveDay(task, today);
  } catch {
    return null;
  }
}

/** A new list where the ranked tasks follow `rankedIds`, in the slots ranked tasks used; dated tasks
 * keep their slots. Ranked tasks missing from rankedIds follow in their old order. */
export function reorderRanked(tasks, rankedIds) {
  const ranked = tasks.filter((t) => !isDated(t));
  const byId = new Map(ranked.map((t) => [t.id, t]));
  const picked = [...new Set(rankedIds)].filter((i) => byId.has(i)).map((i) => byId.get(i));
  const pickedIds = new Set(picked.map((t) => t.id));
  const queue = [...picked, ...ranked.filter((t) => !pickedIds.has(t.id))];
  let n = 0;
  return tasks.map((t) => (isDated(t) ? t : queue[n++]));
}

/** The block of today's plan to work on: the first block of a live task that ends after `nowNaive`
 * (the current block if now is inside it, else the next one). null if the plan is not for today. */
export function nextBlock(dayPlan, nowNaive, liveIds) {
  const live = liveIds instanceof Set ? liveIds : new Set(liveIds);
  if (!dayPlan || dayPlan.date !== nowNaive.slice(0, 10)) return null;
  const now = naiveMs(nowNaive);
  for (const b of dayPlan.blocks || []) {
    const end = naiveMs(`${dayPlan.date}T${b.end}:00`);
    if (live.has(b.task_id) && end > now) return b;
  }
  return null;
}

// ---------------------------------------------------------------- repeating tasks

/** `s` if it is a real "YYYY-MM-DD" day, else null (never throws). Same rule as focus_core._parse_day. */
function parseDay(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s) || s.startsWith("0000")) return null;
  const ms = Date.parse(`${s}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10) === s ? s : null;
}

function ruleMatches(rule, day) {
  const kind = rule.kind;
  if (kind === "daily") return true;
  if (kind === "weekdays") return weekday(day) < 5;
  if (kind === "days") return (rule.days || []).includes(weekdayKey(day));
  if (kind === "every") {
    const gap = daysBetween(rule.anchor, day);
    return gap >= 0 && gap % Math.max(1, Math.trunc(Number(rule.every || 1))) === 0;
  }
  return false;
}

/** A repeating task is active on days its rule matches, unless it was already done that day.
 * A repeating task with a deadline repeats up to and including that day, and is never active after it.
 * A task that does not repeat is always active. */
export function isActive(task, day) {
  if (!task.repeat) return true;
  const end = parseDay(task.deadline);
  if (end !== null && day > end) return false;
  return ruleMatches(task.repeat, day) && task.last_done !== day;
}

/** The first day after `after` on which a repeating task is active; null for other tasks, and null when
 * that day would come after the task's deadline. */
export function nextActiveDay(task, after) {
  if (!task.repeat) return null;
  const end = parseDay(task.deadline);
  const rule = task.repeat;
  if (rule.kind === "every") {
    const step = Math.max(1, Math.trunc(Number(rule.every || 1)));
    const gap = daysBetween(rule.anchor, addDays(after, 1));
    let d = gap <= 0 ? rule.anchor : addDays(rule.anchor, Math.ceil(gap / step) * step);
    if (!isActive(task, d)) d = addDays(d, step);
    return end !== null && d > end ? null : d;
  }
  for (let n = 1; n < 16; n++) {
    const d = addDays(after, n);
    if (isActive(task, d)) return d;
  }
  return null;
}

/** The repeating tasks whose deadline is before `today`. They are finished with and should leave the list.
 * A deadline that is not a real "YYYY-MM-DD" day counts as no deadline, so that task is never expired. */
export function expiredRepeats(tasks, today) {
  return tasks.filter((t) => {
    const end = t.repeat ? parseDay(t.deadline) : null;
    return end !== null && end < today;
  });
}

/** Done on a repeating task: the done entry for that day, and the task goes to sleep (mutates task).
 * `nowNaive` is local time; the entry's id is the same on every device for the same task and day. */
export function completeRepeat(task, nowNaive, actualMin) {
  const day = nowNaive.slice(0, 10);
  const rec = {
    id: uuid5Hex(NS, `rep:${task.id}#${day}`), name: task.name, estimate_min: task.estimate_min,
    actual_min: Math.trunc(actualMin), finished_at: `${day} ${nowNaive.slice(11, 16)}`, details: task.details || "",
    deadline: null, target: null, folder: task.folder ?? null, updated_at: EPOCH, deadline_time: null,
  };
  task.last_done = day;
  task.spent_s = 0;
  return rec;
}

/** The done entry for finishing `task` (like focus_core.finish_task). It keeps the task's id, so a merge
 * drops the task from the list even if another device edited it meanwhile. A repeating task goes through
 * completeRepeat instead, so it stays on the list, asleep until its next day (mutates task). */
export function finishTask(task, nowNaive, actualMin) {
  if (task.repeat) return completeRepeat(task, nowNaive, actualMin);
  return {
    id: task.id, name: task.name, estimate_min: task.estimate_min, actual_min: Math.trunc(actualMin),
    finished_at: `${nowNaive.slice(0, 10)} ${nowNaive.slice(11, 16)}`, details: task.details || "",
    deadline: task.deadline ?? null, target: task.target ?? null, folder: task.folder ?? null, updated_at: EPOCH,
    deadline_time: task.deadline_time ?? null,
  };
}

// ---------------------------------------------------------------- folders

function under(folder, path) {
  return folder != null && (folder === path || folder.startsWith(path + "/"));
}

/** True if `task` is in folder `path` or one of its subfolders. path null means all tasks, NO_FOLDER the tasks
 * without a folder. */
export function inFolder(task, path) {
  if (path === NO_FOLDER) return !task.folder;
  return path == null || under(task.folder, path);
}

/** Every known folder path with its depth, parents included, each folder followed by its subfolders. */
export function folderTree(folders, tasks) {
  const paths = new Set();
  for (const f of [...folders, ...tasks.map((t) => t.folder).filter(Boolean)]) for (const p of withParents(f)) paths.add(p);
  return [...paths].sort((x, y) => cmpTuple(x.split("/"), y.split("/")))
    .map((p) => [p, p.split("/").length - 1]);
}

function completeParents(paths) {
  const out = [...new Set(paths)];
  for (const p of [...out]) for (const parent of withParents(p).slice(0, -1)) if (!out.includes(parent)) out.push(parent);
  return out;
}

/** Rename folder `old` to `neu`, with its subfolders, in doc.folders and on tasks and done tasks (mutates doc). */
export function renameFolder(doc, old, neu) {
  const move = (p) => (under(p, old) ? neu + p.slice(old.length) : p);
  doc.folders = completeParents(doc.folders.map(move));
  for (const t of [...doc.plan.tasks, ...doc.done]) t.folder = move(t.folder ?? null);
  // The folder's notes move with it (like focus_core.rename_folder).
  const notes = doc.folder_notes || (doc.folder_notes = {});
  for (const p of Object.keys(notes).filter((x) => under(x, old)).sort()) {
    const text = notes[p].text;
    if (!text) continue;
    const to = notes[move(p)] || (notes[move(p)] = { text: "", updated_at: EPOCH });
    to.text = to.text.trim() ? `${to.text}\n\n${text}` : text;
    notes[p].text = "";
  }
  for (const x of doc.progress || []) x.folder = move(x.folder ?? null);
}

/** Remove folder `path` and its subfolders; their tasks stay on the list without a folder (mutates doc).
 * Its notes are kept, and show again if a folder with the same name is made later. */
export function deleteFolder(doc, path) {
  doc.folders = doc.folders.filter((p) => !under(p, path));
  for (const t of doc.plan.tasks) if (under(t.folder, path)) t.folder = null;
}

/** Add a folder path (and its parents) to doc.folders (mutates doc). */
export function addFolder(doc, path) {
  doc.folders = completeParents([...doc.folders, path]);
}

// ---------------------------------------------------------------- timer math (like focus_core.TimerState)

/** Seconds on the timer at local time `nowNaive`. 0 when the timer is not running. */
export function timerElapsedS(timer, nowNaive) {
  if (!timer || !timer.running) return 0;
  let live = 0;
  if (timer.started_at && !timer.paused) {
    const ms = naiveMs(nowNaive) - naiveMs(timer.started_at);
    if (Number.isFinite(ms)) live = ms / 1000;
  }
  return roundHalfEven(Number(timer.banked_s || 0) + live);
}

export function timerView(timer, nowNaive) {
  const elapsed = timerElapsedS(timer, nowNaive);
  const est = Math.trunc(Number(timer.estimate_min || 0)) * 60;
  const remaining = Math.max(0, est - elapsed);
  const overtime = Math.max(0, elapsed - est);
  const fraction = est <= 0 ? 0 : Math.max(0, Math.min(1, remaining / est));
  return { elapsed, estimate: est, remaining, overtime, fraction };
}

function fractionElapsed(timer, nowNaive) {
  const v = timerView(timer, nowNaive);
  return v.estimate <= 0 ? 1 : v.elapsed / v.estimate;
}

/** Checkpoints newly crossed at nowNaive; adds them to timer.fired (mutates timer). */
export function timerTick(timer, nowNaive) {
  if (!timer.running) return [];
  const frac = fractionElapsed(timer, nowNaive);
  const fired = [];
  const have = new Set(timer.fired || []);
  for (const c of [...(timer.checkpoints || DEFAULT_CHECKPOINTS)].sort((x, y) => x - y)) {
    if (!have.has(c) && frac >= c) {
      have.add(c);
      fired.push(c);
    }
  }
  timer.fired = [...have].sort((x, y) => x - y);
  return fired;
}

export function timerStart(timer, task, estimateMin, nowNaive, spentS = 0, taskId = null) {
  Object.assign(timer, {
    task, task_id: taskId, estimate_min: Math.trunc(estimateMin), running: true, paused: false,
    started_at: nowNaive, banked_s: Number(spentS), fired: [],
  });
  if (spentS) timerTick(timer, nowNaive);
}

export function timerPause(timer, nowNaive) {
  if (timer.running && !timer.paused) {
    timer.banked_s = Number(timer.banked_s || 0) + (naiveMs(nowNaive) - naiveMs(timer.started_at)) / 1000;
    timer.started_at = null;
    timer.paused = true;
  }
}

export function timerResume(timer, nowNaive) {
  if (timer.running && timer.paused) {
    timer.started_at = nowNaive;
    timer.paused = false;
  }
}

export function timerAddMinutes(timer, minutes, nowNaive) {
  timer.estimate_min = Math.trunc(Number(timer.estimate_min || 0)) + Math.trunc(minutes);
  const frac = fractionElapsed(timer, nowNaive);
  timer.fired = (timer.fired || []).filter((c) => c <= frac);
}

/** Stop the timer like TimerState.skip(): task, task_id and banked_s stay, as in Python. */
export function timerSkip(timer) {
  timer.running = false;
  timer.paused = false;
  timer.started_at = null;
}
