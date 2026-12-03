/* Firebase Admin for the Netlify functions.
   FIREBASE_SERVICE_ACCOUNT holds the service account key (the whole JSON file) from
   Firebase console > Project settings > Service accounts > Generate new private key. */
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";

export const OWNER_EMAILS = ["davek@dutchmeadowsfarm.com"];
export const DRIVER_LOGIN_DOMAIN = "drivers.dutchmeadowsfarm.com";

function app() {
  if (getApps().length) return getApps()[0];
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT isn't set in Netlify yet.");
  let key;
  try { key = JSON.parse(raw); } catch { throw new Error("FIREBASE_SERVICE_ACCOUNT isn't valid. Paste the whole downloaded key file."); }
  return initializeApp({ credential: cert(key) });
}
export const db = () => getFirestore(app());
export const auth = () => getAuth(app());

export class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

/* Checks the caller's login. Returns { uid, email, role, driverId, name } or throws. */
export async function caller(req) {
  const h = req.headers.get("authorization") || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!token) throw new HttpError(401, "Please sign in again.");
  let t;
  try { t = await auth().verifyIdToken(token); } catch { throw new HttpError(401, "Your sign-in expired. Please sign in again."); }
  const email = String(t.email || "").toLowerCase();
  if (OWNER_EMAILS.includes(email)) return { uid: t.uid, email, role: "office", name: "Dave" };
  const u = await db().collection("users").doc(t.uid).get();
  const d = u.exists ? u.data() : null;
  if (!d || d.active !== true) throw new HttpError(403, "This login doesn't have access.");
  return { uid: t.uid, email, role: d.role, driverId: d.driverId || "", name: d.name || "" };
}
export async function requireOffice(req) {
  const c = await caller(req);
  if (c.role !== "office") throw new HttpError(403, "Only office logins can do that.");
  return c;
}
export const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });
