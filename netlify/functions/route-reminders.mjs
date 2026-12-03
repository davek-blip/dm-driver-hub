/* Runs every 15 minutes on Netlify. When automatic texts are on in the app's Settings,
   it texts each driver their route once, about 2 hours (or the set lead time)
   before that day's shop departure. */
import { getConfig, schedulesOn, patchSchedule, buildMessage, buildChangeMessage, diffStops, snapshotStops, driverOf, phoneFor, sendSms, nowParts, departMinutes } from "../lib/route.mjs";

const SETTLE_MS = 5 * 60 * 1000; // wait this long after the last edit before texting a change

export const config = { schedule: "*/15 * * * *" };

export default async () => {
  const log = [];
  try {
    const cfg = await getConfig();
    const st = cfg.settings || {};
    const now = nowParts();
    const upcoming = await schedulesOn(now.date, "GREATER_THAN_OR_EQUAL");

    /* 1) The first text, before departure */
    if (!st.autoText) log.push("Automatic route texts are off.");
    else {
      const lead = Number(st.textLeadMin) || 120;
      for (const s of upcoming.filter(x => x.date === now.date)) {
        const label = `${s.date} ${s.name || s.id}`;
        if (s.autoText && s.autoText.date === s.date) { log.push(`${label}: already sent`); continue; }
        if (s.sentStops) { log.push(`${label}: already texted by hand`); continue; }
        const dep = departMinutes(s);
        if (dep == null) { log.push(`${label}: no departure time`); continue; }
        const until = dep - now.minutes;
        // Send once we're inside the lead time, but not if the route already left over 30 minutes ago
        if (until > lead || until < -30) { log.push(`${label}: not yet (${until} min to departure)`); continue; }
        const driver = driverOf(s, cfg);
        const to = await phoneFor(driver);
        if (!driver || !to) { log.push(`${label}: no driver cell number`); continue; }
        try {
          await sendSms(to, buildMessage(s, cfg, process.env.URL));
          const at = new Date().toISOString();
          await patchSchedule(s.id, { autoText: { date: s.date, at }, lastText: { at, by: "auto", to: driver.name }, sentStops: snapshotStops(s) });
          s.sentStops = snapshotStops(s);
          log.push(`${label}: texted ${driver.name}`);
        } catch (e) {
          log.push(`${label}: FAILED ${e.message}`);
        }
      }
    }

    /* 2) Change texts: stops added or removed after the route was texted */
    if (st.changeTexts === false) log.push("Change texts are off.");
    else {
      for (const s of upcoming.filter(x => x.sentStops)) {
        const label = `${s.date} ${s.name || s.id}`;
        const diff = diffStops(s.sentStops, s);
        if (!diff.added.length && !diff.removed.length) continue;
        const edited = s.updatedAt ? Date.parse(s.updatedAt) : 0;
        if (edited && Date.now() - edited < SETTLE_MS) { log.push(`${label}: change waiting for edits to settle`); continue; }
        const driver = driverOf(s, cfg);
        const to = await phoneFor(driver);
        if (!driver || !to) { log.push(`${label}: change, but no driver cell number`); continue; }
        try {
          await sendSms(to, buildChangeMessage(s, cfg, diff, process.env.URL));
          await patchSchedule(s.id, { lastText: { at: new Date().toISOString(), by: "change", to: driver.name }, sentStops: snapshotStops(s) });
          log.push(`${label}: change texted to ${driver.name} (+${diff.added.length} / -${diff.removed.length})`);
        } catch (e) {
          log.push(`${label}: change FAILED ${e.message}`);
        }
      }
    }
  } catch (e) {
    log.push(`FAILED ${e.message}`);
  }
  console.log(log.join("\n") || "Nothing to do.");
  return new Response(log.join("\n"));
};
