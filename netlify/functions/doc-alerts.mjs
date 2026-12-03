/* Runs every morning. Texts the office (and, if turned on, the driver) when a document's
   expiration date gets close: once at each chosen point (like 60, 30 and 7 days before)
   and once when it expires. Only the newest copy of each document counts. */
import { db } from "../lib/admin.mjs";
import { sendSms, normalizePhone, nowParts } from "../lib/route.mjs";

export const config = { schedule: "0 12 * * *" }; // 12:00 UTC = 7 AM Eastern (8 AM in summer)

const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const fmt = ymd => { const [y, m, d] = ymd.split("-").map(Number); return `${m}/${d}/${y}`; };
const daysBetween = (a, b) => Math.round((Date.UTC(...b.split("-").map((n, i) => i === 1 ? n - 1 : +n)) - Date.UTC(...a.split("-").map((n, i) => i === 1 ? n - 1 : +n))) / 864e5);

export function plan(docs, drivers, settings, today) {
  const points = [...new Set([...(settings.alertDays || [60, 30, 7]).map(Number), 0])].sort((a, b) => a - b);
  const active = Object.fromEntries((drivers || []).filter(d => d.active !== false).map(d => [d.id, d]));
  const latest = {};
  docs.forEach(d => { const k = d.driverId + "|" + norm(d.name); if (!latest[k] || String(d.uploadedAt) > String(latest[k].uploadedAt)) latest[k] = d; });
  const due = [];
  Object.values(latest).forEach(d => {
    if (!d.expires || !active[d.driverId]) return;
    const left = daysBetween(today, d.expires);
    const crossed = points.filter(p => left <= p);
    if (!crossed.length) return;
    const sent = d.alertsSent || [];
    const point = Math.min(...crossed);
    if (sent.includes(point)) return;
    due.push({ doc: d, driver: active[d.driverId], left, point, markSent: [...new Set([...sent, ...crossed])] });
  });
  return due.sort((a, b) => a.left - b.left);
}
function when(left, expires) {
  if (left < 0) return `EXPIRED ${fmt(expires)}`;
  if (left === 0) return `expires TODAY`;
  return `expires ${fmt(expires)} (${left} day${left === 1 ? "" : "s"})`;
}

export default async () => {
  const log = [];
  try {
    const cfgDoc = await db().collection("pickupScheduler").doc("config").get();
    const cfg = cfgDoc.exists ? cfgDoc.data() : {};
    const st = cfg.settings || {};
    const today = nowParts().date;
    const docs = (await db().collection("driverDocs").get()).docs.map(d => ({ id: d.id, ...d.data() }));
    const due = plan(docs, cfg.drivers, st, today);
    if (!due.length) { console.log("No document alerts today."); return new Response("none"); }

    // One text to each office number listing everything due today
    const office = (st.alertPhones || []).map(normalizePhone).filter(Boolean);
    const lines = due.map(x => `${x.driver.name}: ${x.doc.name} ${when(x.left, x.doc.expires)}`);
    const text = `Dutch Meadows driver documents:\n${lines.join("\n")}`;
    for (const to of office) {
      try { await sendSms(to, text); log.push(`office ${to}: sent ${due.length}`); }
      catch (e) { log.push(`office ${to}: FAILED ${e.message}`); }
    }
    if (!office.length) log.push("No office alert numbers set in Settings.");

    // Optional heads-up to each driver
    if (st.alertDriver) {
      const site = (st.siteUrl || process.env.URL || "").replace(/[?#].*$/, "");
      for (const x of due) {
        const p = await db().collection("driverProfiles").doc(x.driver.id).get();
        const to = normalizePhone(p.exists ? p.data().phone : "");
        if (!to) { log.push(`${x.driver.name}: no cell number`); continue; }
        const msg = `Dutch Meadows: your ${x.doc.name} ${when(x.left, x.doc.expires)}. Please renew it and upload the new copy in the Driver Hub${site ? ": " + site : "."}`;
        try { await sendSms(to, msg); log.push(`${x.driver.name}: sent`); }
        catch (e) { log.push(`${x.driver.name}: FAILED ${e.message}`); }
      }
    }

    // Remember what was sent so each point is texted only once
    if (office.length || st.alertDriver) {
      const batch = db().batch();
      due.forEach(x => batch.update(db().collection("driverDocs").doc(x.doc.id), { alertsSent: x.markSent }));
      await batch.commit();
    }
  } catch (e) {
    log.push(`FAILED ${e.message}`);
  }
  console.log(log.join("\n"));
  return new Response(log.join("\n"));
};
