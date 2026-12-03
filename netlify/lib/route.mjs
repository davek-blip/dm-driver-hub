/* Shared code for the route-text functions.
   Reads schedules from Firestore over its REST API (the same data the app uses),
   builds the driver's text, and sends it through Digivoice.
   Digivoice login details come from Netlify environment variables, never from the page. */

import { db } from "./admin.mjs";

const DIGIVOICE_URL = "https://console.digivoice.com/api/v1/messages/index.php";
export const TZ = "America/New_York";

/* ---------- Firestore (through Firebase Admin, so the security rules don't block the server) ---------- */
export async function getConfig() {
  const d = await db().collection("pickupScheduler").doc("config").get();
  if (!d.exists) throw new Error("No app settings found in Firebase.");
  return d.data();
}
export async function getSchedule(id) {
  const d = await db().collection("pickupSchedules").doc(id).get();
  return d.exists ? d.data() : null;
}
const OPS = { EQUAL: "==", GREATER_THAN_OR_EQUAL: ">=" };
export async function schedulesOn(date, op = "EQUAL") {
  const qs = await db().collection("pickupSchedules").where("date", OPS[op] || op, date).get();
  return qs.docs.map(d => d.data());
}
/* Update only the named fields of a schedule, leaving everything else as is */
export async function patchSchedule(id, fields) {
  await db().collection("pickupSchedules").doc(id).update(fields);
}
/* A driver's cell lives in their private profile (older data kept it on the driver) */
export async function phoneFor(driver) {
  if (!driver) return "";
  const p = await db().collection("driverProfiles").doc(driver.id).get();
  return normalizePhone((p.exists && p.data().phone) || driver.phone || "");
}

/* ---------- Time ---------- */
export function nowParts() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}
function toMin(t) { if (!t) return null; const [h, m] = String(t).split(":").map(Number); return isNaN(h) ? null : h * 60 + (m || 0); }
function fmt12(t) {
  const m = toMin(t); if (m == null) return "";
  let h = Math.floor(m / 60) % 24; const mm = String(m % 60).padStart(2, "0"); const ap = h >= 12 ? "PM" : "AM"; h = h % 12 || 12;
  return `${h}:${mm} ${ap}`;
}
function title(date) {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
  return `${day} ${String(m).padStart(2, "0")}/${String(d).padStart(2, "0")}`;
}

/* ---------- Route details ---------- */
export function driverIdOf(s, cfg) {
  if (s.driverId !== undefined && s.driverId !== null) return s.driverId;
  return (cfg.templates || []).find(t => t.id === s.templateId)?.driverId || "";
}
export function driverOf(s, cfg) {
  const id = driverIdOf(s, cfg);
  return (cfg.drivers || []).find(d => d.id === id) || null;
}
export function departMinutes(s) { return toMin(s.stops?.[0]?.time); }

export function normalizePhone(p) {
  const d = String(p || "").replace(/\D/g, "");
  if (d.length === 10) return "+1" + d;
  if (d.length === 11 && d.startsWith("1")) return "+" + d;
  return "";
}

export function buildMessage(s, cfg, siteUrl) {
  const locs = Object.fromEntries((cfg.locations || []).map(l => [l.id, l]));
  const driver = driverOf(s, cfg);
  const stops = s.stops || [];
  const lines = [];
  lines.push(`Dutch Meadows pickups, ${title(s.date)}${s.kind === "oneoff" && s.name ? ` (${s.name})` : ""}`);
  if (stops[0]?.time) lines.push(`Leave shop ${fmt12(stops[0].time)}`);
  lines.push("");
  let n = 0;
  stops.forEach((st, i) => {
    if (i === 0) return;
    const l = locs[st.loc]; if (!l) return;
    n++;
    const t = st.time ? ` ${fmt12(st.time)}` : "";
    const note = st.notes ? ` (${String(st.notes).trim()})` : "";
    lines.push(`${n}. ${l.name}${t}${note}`);
  });
  const link = routeLink(cfg, driver, siteUrl);
  if (link) { lines.push(""); lines.push(`Your route: ${link}`); }
  return lines.join("\n");
}

function routeLink(cfg, driver, siteUrl) {
  const base = (cfg.settings?.siteUrl || siteUrl || "").replace(/[?#].*$/, "").replace(/\/?$/, "/");
  return base.startsWith("http") && driver ? `${base}?driver=${encodeURIComponent(driver.id)}` : "";
}

/* ---------- Change texts ----------
   sentStops is the list of stops (after the shop departure) as of the last text.
   Only added or removed stops count as a change; reordering or time shifts alone don't. */
export function snapshotStops(s) {
  return (s.stops || []).slice(1).filter(x => x && x.loc).map(x => ({ loc: x.loc, time: x.time || "" }));
}
export function diffStops(sent, s) {
  const now = snapshotStops(s);
  const left = {};
  (sent || []).forEach(x => { left[x.loc] = (left[x.loc] || 0) + 1; });
  const added = [];
  now.forEach(x => { if (left[x.loc] > 0) left[x.loc]--; else added.push(x); });
  const still = {};
  now.forEach(x => { still[x.loc] = (still[x.loc] || 0) + 1; });
  const removed = [];
  (sent || []).forEach(x => { if (still[x.loc] > 0) still[x.loc]--; else removed.push(x); });
  return { added, removed };
}
export function buildChangeMessage(s, cfg, diff, siteUrl) {
  const locs = Object.fromEntries((cfg.locations || []).map(l => [l.id, l]));
  const name = id => locs[id]?.name || "a stop";
  const lines = [`Dutch Meadows pickups, ${title(s.date)}: route change`];
  diff.added.forEach(x => lines.push(`Added: ${name(x.loc)}${x.time ? " " + fmt12(x.time) : ""}`));
  diff.removed.forEach(x => lines.push(`Removed: ${name(x.loc)}`));
  lines.push("Times after these stops may have shifted.");
  const link = routeLink(cfg, driverOf(s, cfg), siteUrl);
  if (link) lines.push(`Updated route: ${link}`);
  return lines.join("\n");
}

/* ---------- Digivoice ---------- */
export async function sendSms(to, text) {
  const user = process.env.DIGIVOICE_USER, pass = process.env.DIGIVOICE_TOKEN, from = normalizePhone(process.env.DIGIVOICE_FROM);
  if (!user || !pass || !from) throw new Error("Digivoice isn't set up in Netlify yet (DIGIVOICE_USER, DIGIVOICE_TOKEN and DIGIVOICE_FROM).");
  const r = await fetch(DIGIVOICE_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Basic " + Buffer.from(`${user}:${pass}`).toString("base64")
    },
    body: JSON.stringify({ text, from, to })
  });
  const body = await r.text();
  if (!r.ok) throw new Error(`Digivoice refused the text (HTTP ${r.status}): ${body.slice(0, 200)}`);
  return body.slice(0, 300);
}
