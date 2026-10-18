/*
 * TavinderEvents Festival Mailer — Cloudflare Worker.
 *
 * Independent of the existing TavinderEvents daily birthday/anniversary
 * mailer (sendEmails.js + GitHub Actions + EmailJS). Shares only the
 * Firestore project; it never touches the existing "Event" collection.
 *
 * Firestore collections this program owns:
 *   festival_recipients    doc id = lowercased email, { email, name } — the
 *                          recipient list uploaded from an Excel sheet on the
 *                          admin page (replaced as a whole on each upload)
 *   festivals              one doc per festival occasion (see FESTIVAL FIELDS)
 *   festival_templates     saved email templates { name, subject, bodyHtml }
 *   festival_unsubscribes  doc id = lowercased email; those addresses are skipped
 *   festival_mail_log      one doc per send run, for the admin page's history
 *
 * FESTIVAL FIELDS
 *   name             "Christmas"
 *   date             "2026-12-25" (India calendar date)
 *   recurring_yearly true = also send on the same day/month every later year
 *                    (fixed-date festivals like Christmas); false for festivals
 *                    whose date moves (Eid, Diwali) — add next year's date then
 *   template_id      id of a festival_templates doc
 *   active           only active festivals are sent by the daily schedule
 *   last_sent_on     "YYYY-MM-DD" written after a send — the duplicate guard
 *   sending_on       "YYYY-MM-DD" while a send is in progress
 *
 * Jobs:
 *   scheduled()  daily cron (wrangler.toml): send today's due festivals
 *   POST /       admin API, requires header X-Admin-Key == env.ADMIN_KEY
 *                  { action: "ping" }
 *                  { action: "recipients" }
 *                  { action: "send_test", to, templateId, festivalName? }
 *                  { action: "send_festival", festivalId, force? }
 *                  { action: "send_template", templateId, festivalName?, emails }
 *                                 send a template now to the chosen people
 *                                 (only addresses on the recipient list)
 *                  { action: "run_due" }   same as the daily cron, right now
 *   /unsubscribe GET shows a confirm button; POST records the unsubscribe
 *                (also handles mail clients' one-click List-Unsubscribe-Post)
 *
 * Templates may use {{name}}, {{email}}, {{festival}}, {{year}} and
 * {{unsubscribe_url}}. If a template has no {{unsubscribe_url}}, a small
 * unsubscribe footer is appended automatically.
 */

const COLLECTIONS = {
  recipients: "festival_recipients",
  festivals: "festivals",
  templates: "festival_templates",
  unsubscribes: "festival_unsubscribes",
  log: "festival_mail_log"
};

// Resend's batch endpoint takes at most 100 emails per call; pausing between
// calls keeps well inside its default 2-requests-per-second rate limit.
const RESEND_BATCH_SIZE = 100;
const BATCH_DELAY_MS = 700;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ───────────────────────── DATES ───────────────────────── */

// India has no daylight saving, so a fixed +5:30 offset is exact.
export function indiaDateString(date = new Date()) {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function isFestivalDueOn(festival, today) {
  if (!festival || !/^\d{4}-\d{2}-\d{2}$/.test(festival.date || "")) return false;
  if (festival.date === today) return true;
  // Yearly repeat: same month-day in any LATER year.
  return festival.recurring_yearly === true &&
    festival.date.slice(5) === today.slice(5) &&
    festival.date.slice(0, 4) < today.slice(0, 4);
}

/* ───────────────────────── TEXT HELPERS ───────────────────────── */

export function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// vars values come HTML-escaped into the body and raw into the subject.
export function fillPlaceholders(str, vars, { html }) {
  return String(str || "").replace(/\{\{\s*(name|email|festival|year|unsubscribe_url)\s*\}\}/gi, (_, key) => {
    const value = vars[key.toLowerCase()] ?? "";
    return html ? escapeHtml(value) : value;
  });
}

export function htmlToPlainText(html) {
  return String(html || "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, "$2 ($1)")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|tr|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const UNSUBSCRIBE_FOOTER =
  '<div style="max-width:600px;margin:18px auto 0;text-align:center;font-family:Arial,sans-serif;font-size:11px;color:#999999;">' +
  "You are receiving this festival greeting from Tavinder Arora. " +
  '<a href="{{unsubscribe_url}}" style="color:#999999;">Unsubscribe</a></div>';

export function buildEmail(template, recipient, festivalName, year, unsubscribeUrl) {
  const vars = {
    name: recipient.name,
    email: recipient.email,
    festival: festivalName || "",
    year: String(year),
    unsubscribe_url: unsubscribeUrl
  };
  let bodyHtml = template.bodyHtml || "";
  if (!/\{\{\s*unsubscribe_url\s*\}\}/i.test(bodyHtml)) bodyHtml += UNSUBSCRIBE_FOOTER;
  const html = fillPlaceholders(bodyHtml, vars, { html: true });
  return {
    subject: fillPlaceholders(template.subject, vars, { html: false }),
    html,
    text: htmlToPlainText(html)
  };
}

/* ───────────────────────── UNSUBSCRIBE TOKENS ───────────────────────── */

function base64url(bytes) {
  let binary = "";
  const view = new Uint8Array(bytes);
  for (let i = 0; i < view.length; i++) binary += String.fromCharCode(view[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function unsubscribeToken(secret, email) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(email.toLowerCase()));
  return base64url(sig).slice(0, 32);
}

async function unsubscribeUrl(env, email) {
  const base = String(env.WORKER_URL || "").replace(/\/+$/, "");
  const token = await unsubscribeToken(env.UNSUBSCRIBE_SECRET, email);
  return `${base}/unsubscribe?e=${encodeURIComponent(email)}&t=${token}`;
}

/* ───────────────────────── FIRESTORE (REST) ───────────────────────── */

// Signs a short-lived JWT with the service account key and swaps it for an
// OAuth access token — same server-to-server flow as the sikhsinindia Worker.
async function getAccessToken(env) {
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
  const now = Math.floor(Date.now() / 1000);
  const enc = (obj) => base64url(new TextEncoder().encode(JSON.stringify(obj)));
  const signingInput = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600
  })}`;

  const pem = sa.private_key
    .replace(/\\n/g, "\n")
    .replace("-----BEGIN PRIVATE KEY-----", "")
    .replace("-----END PRIVATE KEY-----", "")
    .replace(/\s/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "pkcs8", der.buffer, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(signingInput));

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${signingInput}.${base64url(sig)}`
    })
  });
  const json = await res.json();
  if (!res.ok) throw new Error("Could not get Google access token: " + JSON.stringify(json));
  return json.access_token;
}

export function decodeValue(v) {
  if (!v || typeof v !== "object") return null;
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("nullValue" in v) return null;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(decodeValue);
  if ("mapValue" in v) return decodeFields(v.mapValue.fields || {});
  return null;
}

function decodeFields(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = decodeValue(v);
  return out;
}

export function encodeValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
  if (typeof v === "object") return { mapValue: { fields: encodeFields(v) } };
  return { stringValue: String(v) };
}

function encodeFields(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[k] = encodeValue(v);
  return out;
}

class Firestore {
  constructor(env, token) {
    this.base = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents`;
    this.token = token;
  }

  async request(method, path, body) {
    const res = await fetch(this.base + path, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    const json = text ? JSON.parse(text) : {};
    return { ok: res.ok, status: res.status, json };
  }

  static toDoc(raw) {
    return { id: raw.name.split("/").pop(), updateTime: raw.updateTime, data: decodeFields(raw.fields) };
  }

  async get(collection, id) {
    const r = await this.request("GET", `/${collection}/${encodeURIComponent(id)}`);
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`Firestore get ${collection}/${id} failed: ${JSON.stringify(r.json)}`);
    return Firestore.toDoc(r.json);
  }

  async list(collection, fieldMask) {
    const docs = [];
    let pageToken = "";
    do {
      const qs = new URLSearchParams({ pageSize: "300" });
      if (pageToken) qs.set("pageToken", pageToken);
      (fieldMask || []).forEach((f) => qs.append("mask.fieldPaths", f));
      const r = await this.request("GET", `/${collection}?${qs}`);
      if (!r.ok) throw new Error(`Firestore list ${collection} failed: ${JSON.stringify(r.json)}`);
      (r.json.documents || []).forEach((raw) => docs.push(Firestore.toDoc(raw)));
      pageToken = r.json.nextPageToken || "";
    } while (pageToken);
    return docs;
  }

  // Updates only the given fields. With `updateTime`, the write is rejected
  // (returns false) if the doc changed since it was read — used to claim a
  // festival so two overlapping runs can never both send it.
  async update(collection, id, data, updateTime) {
    const qs = new URLSearchParams();
    Object.keys(data).forEach((f) => qs.append("updateMask.fieldPaths", f));
    if (updateTime) qs.set("currentDocument.updateTime", updateTime);
    const r = await this.request("PATCH", `/${collection}/${encodeURIComponent(id)}?${qs}`, { fields: encodeFields(data) });
    if (!r.ok && updateTime && r.json.error && r.json.error.status === "FAILED_PRECONDITION") return false;
    if (!r.ok) throw new Error(`Firestore update ${collection}/${id} failed: ${JSON.stringify(r.json)}`);
    return true;
  }

  async set(collection, id, data) {
    const r = await this.request("PATCH", `/${collection}/${encodeURIComponent(id)}`, { fields: encodeFields(data) });
    if (!r.ok) throw new Error(`Firestore set ${collection}/${id} failed: ${JSON.stringify(r.json)}`);
  }

  async add(collection, data) {
    const r = await this.request("POST", `/${collection}`, { fields: encodeFields(data) });
    if (!r.ok) throw new Error(`Firestore add ${collection} failed: ${JSON.stringify(r.json)}`);
  }
}

export async function openFirestore(env) {
  return new Firestore(env, await getAccessToken(env));
}

/* ───────────────────────── RECIPIENTS ───────────────────────── */

// One entry per unique email on the uploaded recipient list (an address
// listed twice gets one festival email, not two), minus anyone in
// festival_unsubscribes.
export function buildRecipients(recipientDocs, unsubscribedIds, env) {
  const unsubscribed = new Set(unsubscribedIds.map((id) => id.toLowerCase()));
  const byEmail = new Map();
  let excluded = 0;

  for (const doc of recipientDocs) {
    const d = doc.data;
    const email = String(d.email || "").trim();
    if (!EMAIL_RE.test(email)) continue;
    const key = email.toLowerCase();
    const name = String(d.name || "").trim();
    const existing = byEmail.get(key);
    if (!existing) byEmail.set(key, { email, name });
    else if (!existing.name && name) existing.name = name;
  }

  const recipients = [];
  for (const [key, r] of byEmail) {
    if (unsubscribed.has(key)) { excluded++; continue; }
    recipients.push({ email: r.email, name: r.name || env.DEFAULT_GREETING_NAME || "Friend" });
  }
  recipients.sort((a, b) => a.name.localeCompare(b.name) || a.email.localeCompare(b.email));
  return { recipients, excluded };
}

async function loadRecipients(db, env) {
  const [list, unsubs] = await Promise.all([
    db.list(COLLECTIONS.recipients, ["email", "name"]),
    db.list(COLLECTIONS.unsubscribes, ["email"])
  ]);
  return buildRecipients(list, unsubs.map((d) => d.id), env);
}

/* ───────────────────────── RESEND ───────────────────────── */

function resendMessage(env, recipient, email, unsubUrl) {
  const msg = {
    from: env.FROM_ADDRESS,
    to: [recipient.email],
    subject: email.subject,
    html: email.html,
    text: email.text,
    headers: {
      "List-Unsubscribe": `<${unsubUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click"
    }
  };
  if (env.REPLY_TO) msg.reply_to = env.REPLY_TO;
  return msg;
}

async function resendSend(env, path, body, idempotencyKey) {
  const headers = { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" };
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const res = await fetch(`https://api.resend.com${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`Resend API error (HTTP ${res.status}): ${text}`);
  return text;
}

/* ───────────────────────── SENDING ───────────────────────── */

// Sends one template to each recipient (their own email each), in Resend
// batches. keyPrefix + batch number is the Resend idempotency key, so a
// retry with the same prefix never sends the same batch twice.
async function sendToRecipients(env, template, recipients, festivalName, year, keyPrefix) {
  let sent = 0;
  const errors = [];
  for (let i = 0; i < recipients.length; i += RESEND_BATCH_SIZE) {
    const chunk = recipients.slice(i, i + RESEND_BATCH_SIZE);
    const messages = await Promise.all(chunk.map(async (r) => {
      const unsubUrl = await unsubscribeUrl(env, r.email);
      return resendMessage(env, r, buildEmail(template, r, festivalName, year, unsubUrl), unsubUrl);
    }));
    try {
      await resendSend(env, "/emails/batch", messages, `${keyPrefix}-${i / RESEND_BATCH_SIZE}`);
      sent += chunk.length;
    } catch (err) {
      errors.push(`Recipients ${i + 1}-${i + chunk.length}: ${err.message || err}`);
    }
    if (i + RESEND_BATCH_SIZE < recipients.length) await sleep(BATCH_DELAY_MS);
  }
  return { sent, errors };
}

async function sendFestival(env, db, festivalDoc, { today, trigger, force }) {
  const festival = festivalDoc.data;
  const label = `"${festival.name}" (${festivalDoc.id})`;

  if (!force && festival.last_sent_on === today) {
    return { festival: festival.name, skipped: "already sent today" };
  }
  if (!force && festival.sending_on === today) {
    return { festival: festival.name, skipped: "a send already started today (may have been interrupted — use Send Now with force to retry)" };
  }

  const templateDoc = festival.template_id ? await db.get(COLLECTIONS.templates, festival.template_id) : null;
  if (!templateDoc) {
    await db.update(COLLECTIONS.festivals, festivalDoc.id, { last_status: `No template found (template_id "${festival.template_id || ""}")` });
    return { festival: festival.name, skipped: "template not found" };
  }

  // Claim: only succeeds if nobody else touched this festival since we read it.
  const claimed = await db.update(
    COLLECTIONS.festivals, festivalDoc.id,
    { sending_on: today, last_status: `Sending (${trigger})...` },
    festivalDoc.updateTime
  );
  if (!claimed) return { festival: festival.name, skipped: "another run claimed it first" };

  const { recipients, excluded } = await loadRecipients(db, env);
  const year = Number(today.slice(0, 4));
  // Same key on a retry of the same festival/day = Resend won't resend it.
  const { sent, errors } = await sendToRecipients(
    env, templateDoc.data, recipients, festival.name, year,
    `${festivalDoc.id}-${today}${force ? "-f" + Date.now() : ""}`
  );

  const failed = recipients.length - sent;
  const status = recipients.length === 0
    ? "No recipients found"
    : `Sent ${sent} of ${recipients.length}${failed ? ` — ${failed} failed` : ""} (${trigger})`;

  await db.update(COLLECTIONS.festivals, festivalDoc.id, {
    last_sent_on: today,
    last_sent_at: new Date(),
    last_sent_count: sent,
    last_failed_count: failed,
    last_status: status,
    sending_on: null
  });
  await db.add(COLLECTIONS.log, {
    festival_id: festivalDoc.id,
    festival_name: festival.name,
    template_id: festival.template_id,
    template_name: templateDoc.data.name || "",
    date: today,
    trigger,
    recipients: recipients.length,
    unsubscribed_skipped: excluded,
    sent,
    failed,
    errors: errors.slice(0, 5),
    created_at: new Date()
  });

  console.log(`${label}: ${status}`);
  errors.forEach((e) => console.warn(`  ${e}`));
  return { festival: festival.name, sent, failed, recipients: recipients.length, errors };
}

// Manual send of a template to people picked on the admin page. Only
// addresses that are on the recipient list (and not unsubscribed) are sent,
// so this can't be used to mail arbitrary addresses.
async function sendTemplateToSelected(env, db, payload, today) {
  const templateDoc = await db.get(COLLECTIONS.templates, String(payload.templateId || ""));
  if (!templateDoc) return { error: "Template not found — save it first", status: 404 };

  const wanted = new Set((Array.isArray(payload.emails) ? payload.emails : []).map((e) => String(e).trim().toLowerCase()));
  if (!wanted.size) return { error: "No recipients selected", status: 400 };

  const { recipients } = await loadRecipients(db, env);
  const chosen = recipients.filter((r) => wanted.has(r.email.toLowerCase()));
  if (!chosen.length) return { error: "None of the selected people are on the recipient list", status: 400 };

  const festivalName = String(payload.festivalName || "").trim() || templateDoc.data.name || "";
  const { sent, errors } = await sendToRecipients(
    env, templateDoc.data, chosen, festivalName, Number(today.slice(0, 4)), `sel-${templateDoc.id}-${Date.now()}`
  );
  const failed = chosen.length - sent;

  await db.add(COLLECTIONS.log, {
    festival_id: null,
    festival_name: festivalName,
    template_id: templateDoc.id,
    template_name: templateDoc.data.name || "",
    date: today,
    trigger: "manual (selected)",
    recipients: chosen.length,
    unsubscribed_skipped: wanted.size - chosen.length,
    sent,
    failed,
    errors: errors.slice(0, 5),
    created_at: new Date()
  });
  console.log(`Template "${templateDoc.data.name}" to ${chosen.length} selected: sent ${sent}, failed ${failed}`);
  return { sent, failed, recipients: chosen.length, skipped_not_on_list: wanted.size - chosen.length, errors };
}

export async function runDue(env, db, today = indiaDateString(), trigger = "schedule") {
  const festivals = await db.list(COLLECTIONS.festivals);
  const due = festivals.filter((f) => f.data.active === true && isFestivalDueOn(f.data, today));
  console.log(`${today}: ${due.length} active festival(s) due out of ${festivals.length}.`);
  const results = [];
  for (const f of due) {
    try {
      results.push(await sendFestival(env, db, f, { today, trigger, force: false }));
    } catch (err) {
      console.error(`Festival ${f.id} failed:`, err);
      results.push({ festival: f.data.name, error: String(err.message || err) });
    }
  }
  return { today, due: due.length, results };
}

/* ───────────────────────── HTTP ───────────────────────── */

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Admin-Key"
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

function page(title, bodyHtml, status = 200) {
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${escapeHtml(title)}</title><style>body{font-family:Arial,sans-serif;background:#f5f0e8;color:#0d1b3e;` +
    `display:flex;justify-content:center;padding:40px 16px}main{background:#fff;max-width:440px;width:100%;padding:28px;` +
    `border-radius:8px;border-left:5px solid #F7941D;text-align:center}button{background:#F7941D;color:#0d1b3e;border:0;` +
    `padding:12px 22px;font-weight:700;border-radius:5px;cursor:pointer;font-size:15px}</style></head>` +
    `<body><main>${bodyHtml}</main></body></html>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}

async function handleUnsubscribe(request, env, url) {
  const email = (url.searchParams.get("e") || "").trim();
  const token = url.searchParams.get("t") || "";
  if (!EMAIL_RE.test(email) || token !== await unsubscribeToken(env.UNSUBSCRIBE_SECRET, email)) {
    return page("Invalid link", "<h2>This unsubscribe link is not valid.</h2>", 400);
  }
  if (request.method === "GET") {
    // A button rather than unsubscribing on GET, because email security
    // scanners open every link in a message and would unsubscribe people.
    return page("Unsubscribe",
      `<h2>Unsubscribe from festival greetings?</h2><p>${escapeHtml(email)}</p>` +
      `<form method="POST"><button type="submit">Yes, unsubscribe me</button></form>`);
  }
  const db = await openFirestore(env);
  await db.set(COLLECTIONS.unsubscribes, email.toLowerCase(), { email, source: "link", created_at: new Date() });
  return page("Unsubscribed", "<h2>You're unsubscribed.</h2><p>You won't receive festival greetings any more.</p>");
}

async function handleAdmin(request, env) {
  if (!env.ADMIN_KEY || request.headers.get("X-Admin-Key") !== env.ADMIN_KEY) {
    return json({ error: "Wrong admin key" }, 401);
  }
  let payload;
  try { payload = await request.json(); } catch { return json({ error: "Invalid JSON body" }, 400); }

  const today = indiaDateString();
  const db = await openFirestore(env);

  switch (payload.action) {
    case "ping":
      return json({ ok: true, today, from: env.FROM_ADDRESS });

    case "recipients": {
      const { recipients, excluded } = await loadRecipients(db, env);
      return json({ recipients, unsubscribed_skipped: excluded });
    }

    case "send_template": {
      const result = await sendTemplateToSelected(env, db, payload, today);
      return result.error ? json({ error: result.error }, result.status) : json(result);
    }

    case "send_test": {
      const to = String(payload.to || "").trim();
      if (!EMAIL_RE.test(to)) return json({ error: "Enter a valid test email address" }, 400);
      const tpl = await db.get(COLLECTIONS.templates, String(payload.templateId || ""));
      if (!tpl) return json({ error: "Template not found — save it first" }, 404);
      const recipient = { email: to, name: payload.name || env.DEFAULT_GREETING_NAME || "Friend" };
      const unsubUrl = await unsubscribeUrl(env, to);
      const email = buildEmail(tpl.data, recipient, payload.festivalName || tpl.data.name, Number(today.slice(0, 4)), unsubUrl);
      email.subject = "[TEST] " + email.subject;
      await resendSend(env, "/emails", resendMessage(env, recipient, email, unsubUrl));
      return json({ ok: true, to });
    }

    case "send_festival": {
      const doc = await db.get(COLLECTIONS.festivals, String(payload.festivalId || ""));
      if (!doc) return json({ error: "Festival not found" }, 404);
      return json(await sendFestival(env, db, doc, { today, trigger: "manual", force: payload.force === true }));
    }

    case "run_due":
      return json(await runDue(env, db, today, "manual run"));

    default:
      return json({ error: `Unknown action "${payload.action}"` }, 400);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
      if (url.pathname === "/unsubscribe") return await handleUnsubscribe(request, env, url);
      if (request.method === "POST" && url.pathname === "/") return await handleAdmin(request, env);
      return json({ error: "Not found" }, 404);
    } catch (err) {
      console.error(err);
      return json({ error: String(err.message || err) }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      const db = await openFirestore(env);
      const result = await runDue(env, db, indiaDateString(new Date(event.scheduledTime)), "schedule");
      console.log(JSON.stringify(result));
    })());
  }
};
