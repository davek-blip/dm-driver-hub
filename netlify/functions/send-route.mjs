/* Text a schedule's route to its driver (the app's "Text route" button),
   preview that text, or send a test text from Settings.
   Only office logins can use it. */
import { getConfig, getSchedule, patchSchedule, buildMessage, buildChangeMessage, diffStops, snapshotStops, driverOf, normalizePhone, phoneFor, sendSms } from "../lib/route.mjs";
import { requireOffice, json } from "../lib/admin.mjs";

export default async (req) => {
  if (req.method !== "POST") return json(405, { error: "Use POST" });
  let body;
  try { body = await req.json(); } catch { return json(400, { error: "Bad request" }); }

  try { await requireOffice(req); } catch (e) { return json(e.status || 401, { error: e.message }); }

  try {
    if (body.action === "test") {
      const to = normalizePhone(body.to);
      if (!to) return json(400, { error: "Enter a 10-digit phone number for the test." });
      const res = await sendSms(to, "Test text from the Dutch Meadows Pickup Scheduler. Route texts are working.");
      return json(200, { ok: true, to, digivoice: res });
    }

    const id = String(body.scheduleId || "");
    if (!id) return json(400, { error: "Missing schedule" });
    const [cfg, s] = await Promise.all([getConfig(), getSchedule(id)]);
    if (!s) return json(404, { error: "That schedule no longer exists." });

    const driver = driverOf(s, cfg);
    if (!driver) return json(400, { error: "This schedule has no driver assigned." });
    const to = await phoneFor(driver);
    if (!to) return json(400, { error: `${driver.name} has no cell number. Add it on the Drivers tab.` });

    if (body.action === "previewChanges" || body.action === "changes") {
      if (!s.sentStops) return json(400, { error: "This route hasn't been texted yet, so there are no changes to send. Use Text route." });
      const diff = diffStops(s.sentStops, s);
      if (!diff.added.length && !diff.removed.length) return json(400, { error: "No stops were added or removed since the last text." });
      const ctext = buildChangeMessage(s, cfg, diff, process.env.URL);
      if (body.action === "previewChanges") return json(200, { ok: true, to, driver: driver.name, text: ctext });
      await sendSms(to, ctext);
      const lastText = { at: new Date().toISOString(), by: "change", to: driver.name };
      await patchSchedule(id, { lastText, sentStops: snapshotStops(s) });
      return json(200, { ok: true, to, driver: driver.name, lastText });
    }

    const text = buildMessage(s, cfg, process.env.URL);
    if (body.action === "preview") return json(200, { ok: true, to, driver: driver.name, text });

    // Guard against double taps
    const last = s.lastText?.at ? Date.parse(s.lastText.at) : 0;
    if (!body.force && last && Date.now() - last < 2 * 60 * 1000)
      return json(409, { error: "This route was texted less than 2 minutes ago." });

    await sendSms(to, text);
    const lastText = { at: new Date().toISOString(), by: "manual", to: driver.name };
    await patchSchedule(id, { lastText, sentStops: snapshotStops(s) });
    return json(200, { ok: true, to, driver: driver.name, lastText });
  } catch (e) {
    return json(502, { error: e.message || String(e) });
  }
};
