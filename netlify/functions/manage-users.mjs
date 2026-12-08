/* Office-only: create driver and office logins, change passwords, turn logins on or off.
   Logins live in Firebase Authentication; users/{uid} says what each login may see. */
import { auth, db, requireOffice, json, DRIVER_LOGIN_DOMAIN, OWNER_EMAILS } from "../lib/admin.mjs";

export default async (req) => {
  if (req.method !== "POST") return json(405, { error: "Use POST" });
  let me;
  try { me = await requireOffice(req); } catch (e) { return json(e.status || 401, { error: e.message }); }
  let b;
  try { b = await req.json(); } catch { return json(400, { error: "Bad request" }); }

  try {
    if (b.action === "create") {
      const password = String(b.password || "");
      if (password.length < 8) return json(400, { error: "Password must be at least 8 characters." });
      let email, login, role, driverId = "";
      if (b.kind === "driver") {
        login = String(b.username || "").trim().toLowerCase();
        if (!/^[a-z0-9._-]{3,30}$/.test(login)) return json(400, { error: "Username: 3 to 30 letters or numbers, no spaces." });
        email = `${login}@${DRIVER_LOGIN_DOMAIN}`;
        role = "driver";
        driverId = String(b.driverId || "");
        if (!driverId) return json(400, { error: "Missing driver." });
        const taken = await db().collection("users").where("driverId", "==", driverId).get();
        if (!taken.empty) return json(409, { error: "This driver already has a login." });
      } else if (b.kind === "office") {
        email = login = String(b.email || "").trim().toLowerCase();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(400, { error: "That email doesn't look right." });
        if (OWNER_EMAILS.includes(email)) return json(400, { error: "That email already has office access." });
        role = "office";
      } else return json(400, { error: "Unknown login type" });

      let user;
      try {
        user = await auth().createUser({ email, password, displayName: String(b.name || login).slice(0, 80) });
      } catch (e) {
        if (e.code === "auth/email-already-exists") return json(409, { error: b.kind === "driver" ? "That username is taken. Try another." : "That email already has a login." });
        throw e;
      }
      await db().collection("users").doc(user.uid).set({
        role, driverId, login, name: String(b.name || login).slice(0, 80), active: true,
        createdAt: new Date().toISOString(), createdBy: me.email
      });
      return json(200, { ok: true, uid: user.uid, login });
    }

    const isOwner = OWNER_EMAILS.includes(me.email);

    /* Owner only: link an office login (or the owner's own login) to a driver, so it can switch to that driver's side */
    if (b.action === "linkDriver") {
      if (!isOwner) return json(403, { error: "Only the owner can change who drives." });
      const uid = String(b.uid || ""), driverId = String(b.driverId || "");
      if (!uid) return json(400, { error: "Missing login." });
      if (driverId) {
        const taken = await db().collection("users").where("driverId", "==", driverId).get();
        if (taken.docs.some(d => d.id !== uid)) return json(409, { error: "That driver already has a login linked." });
      }
      const ref = db().collection("users").doc(uid), cur = await ref.get();
      if (!cur.exists) {
        if (uid !== me.uid) return json(404, { error: "That login wasn't found." });
        await ref.set({ role: "office", driverId, login: me.email, name: "Dave", active: true, createdAt: new Date().toISOString(), createdBy: me.email });
      } else {
        if (cur.data().role !== "office") return json(400, { error: "Only office logins can be linked this way." });
        await ref.update({ driverId });
      }
      return json(200, { ok: true });
    }

    const uid = String(b.uid || "");
    const doc = await db().collection("users").doc(uid).get();
    if (!uid || !doc.exists) return json(404, { error: "That login wasn't found." });

    if (b.action === "setPassword") {
      const password = String(b.password || "");
      if (password.length < 8) return json(400, { error: "Password must be at least 8 characters." });
      await auth().updateUser(uid, { password });
      return json(200, { ok: true });
    }
    /* Owner only: let a driver's login also use the office side (or take it away again) */
    if (b.action === "setOffice") {
      if (!isOwner) return json(403, { error: "Only the owner can give office access." });
      const d = doc.data();
      if (!d.driverId) return json(400, { error: "This login isn't linked to a driver." });
      await doc.ref.update({ role: b.on === true ? "office" : "driver" });
      return json(200, { ok: true });
    }
    if (b.action === "setActive") {
      const active = b.active === true;
      await auth().updateUser(uid, { disabled: !active });
      if (!active) await auth().revokeRefreshTokens(uid);
      await doc.ref.update({ active });
      return json(200, { ok: true, active });
    }
    return json(400, { error: "Unknown action" });
  } catch (e) {
    return json(500, { error: e.message || String(e) });
  }
};
