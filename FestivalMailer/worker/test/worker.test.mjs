// Offline tests for the Festival Mailer Worker. Google OAuth, Firestore and
// Resend are replaced by an in-memory fake, so no real email is sent and no
// real data is touched. Run from FestivalMailer/worker:  node --test
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import worker, {
  isFestivalDueOn, buildRecipients, buildEmail, runDue, unsubscribeToken, encodeValue
} from "../src/index.js";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ENV = {
  FIREBASE_PROJECT_ID: "test-project",
  FIREBASE_SERVICE_ACCOUNT: JSON.stringify({
    client_email: "mailer@test-project.iam.gserviceaccount.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" })
  }),
  RESEND_API_KEY: "re_test",
  ADMIN_KEY: "admin-secret",
  UNSUBSCRIBE_SECRET: "unsub-secret",
  FROM_ADDRESS: "Tavinder <greetings@example.com>",
  REPLY_TO: "",
  WORKER_URL: "https://mailer.example.workers.dev/",
  DEFAULT_GREETING_NAME: "Friend"
};

/* ───────────── fake Google / Firestore / Resend ───────────── */
let store, resendCalls, failResendBatch, clock;
const DOCS = "/v1/projects/test-project/databases/(default)/documents/";

function putDoc(col, id, data) {
  const fields = {};
  for (const [k, v] of Object.entries(data)) fields[k] = encodeValue(v);
  store[col] ??= {};
  store[col][id] = { fields, updateTime: `t${++clock}` };
}
function rawDoc(col, id) {
  const d = store[col][id];
  return { name: `projects/test-project/databases/(default)/documents/${col}/${id}`, fields: d.fields, updateTime: d.updateTime };
}
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url);
  const method = init.method || "GET";

  if (url.host === "oauth2.googleapis.com") return reply({ access_token: "fake-token" });

  if (url.host === "api.resend.com") {
    const body = JSON.parse(init.body);
    resendCalls.push({ path: url.pathname, body, idempotencyKey: init.headers["Idempotency-Key"] });
    if (url.pathname === "/emails/batch" && failResendBatch === resendCalls.filter((c) => c.path === "/emails/batch").length) {
      return reply({ message: "rate limited" }, 429);
    }
    return reply({ data: [{ id: "email_1" }] });
  }

  if (url.host === "firestore.googleapis.com") {
    assert.equal(init.headers.Authorization, "Bearer fake-token");
    const [col, id] = decodeURIComponent(url.pathname.slice(DOCS.length)).split("/");
    if (method === "GET" && !id) return reply({ documents: Object.keys(store[col] || {}).map((k) => rawDoc(col, k)) });
    if (method === "GET") return store[col]?.[id] ? reply(rawDoc(col, id)) : reply({ error: { status: "NOT_FOUND" } }, 404);
    if (method === "POST") { const newId = `auto${++clock}`; store[col] ??= {}; store[col][newId] = { fields: JSON.parse(init.body).fields, updateTime: `t${++clock}` }; return reply(rawDoc(col, newId)); }
    if (method === "PATCH") {
      const precondition = url.searchParams.get("currentDocument.updateTime");
      if (precondition && store[col]?.[id]?.updateTime !== precondition) {
        return reply({ error: { code: 400, status: "FAILED_PRECONDITION" } }, 400);
      }
      const { fields } = JSON.parse(init.body);
      const mask = url.searchParams.getAll("updateMask.fieldPaths");
      store[col] ??= {};
      const existing = store[col][id]?.fields || {};
      const merged = mask.length ? { ...existing } : {};
      for (const [k, v] of Object.entries(fields)) merged[k] = v;
      store[col][id] = { fields: merged, updateTime: `t${++clock}` };
      return reply(rawDoc(col, id));
    }
  }
  throw new Error(`Unexpected fetch: ${method} ${url}`);
};

function decoded(col, id) {
  const out = {};
  for (const [k, v] of Object.entries(store[col][id].fields)) out[k] = Object.values(v)[0];
  return out;
}

// Opens the same Firestore client production uses (fetch is faked above).
async function db() {
  const mod = await import("../src/index.js");
  return mod.openFirestore(ENV);
}

beforeEach(() => {
  store = {};
  resendCalls = [];
  failResendBatch = 0;
  clock = 0;

  putDoc("festival_templates", "tplXmas", {
    name: "Christmas Greetings",
    subject: "Merry Christmas, {{name}}!",
    bodyHtml: "<p>Dear {{name}}, happy {{festival}} {{year}}!</p>"
  });
  putDoc("festivals", "xmas", { name: "Christmas", date: "2025-12-25", recurring_yearly: true, template_id: "tplXmas", active: true });
  putDoc("festivals", "diwali", { name: "Diwali", date: "2026-12-25", recurring_yearly: false, template_id: "tplXmas", active: false });
  putDoc("festivals", "eid", { name: "Eid", date: "2027-03-10", recurring_yearly: false, template_id: "tplXmas", active: true });

  // 240 people from the uploaded Excel list; person 7 has no name. The Event
  // table must be ignored entirely.
  for (let i = 1; i <= 240; i++) {
    putDoc("festival_recipients", `person${i}@example.com`, { email: `person${i}@example.com`, name: i === 7 ? "" : `Person ${i}` });
  }
  putDoc("festival_recipients", "not-an-email", { email: "not-an-email", name: "Bad" });
  putDoc("Event", "e1", { To_Email: "event-only@example.com", To_Gname: "Event Person", Occasion: "Birthday" });
  putDoc("festival_unsubscribes", "person3@example.com", { email: "person3@example.com" });
});

/* ───────────── pure logic ───────────── */

test("festival due-date matching", () => {
  assert.equal(isFestivalDueOn({ date: "2026-12-25" }, "2026-12-25"), true);
  assert.equal(isFestivalDueOn({ date: "2026-12-25" }, "2027-12-25"), false, "one-off doesn't repeat");
  assert.equal(isFestivalDueOn({ date: "2025-12-25", recurring_yearly: true }, "2027-12-25"), true, "yearly repeats");
  assert.equal(isFestivalDueOn({ date: "2027-12-25", recurring_yearly: true }, "2026-12-25"), false, "not before its first year");
  assert.equal(isFestivalDueOn({ date: "bad" }, "2026-12-25"), false);
});

test("recipients are de-duplicated, validated, and skip unsubscribes", () => {
  const docs = [
    { data: { email: "a@example.com", name: "" } },
    { data: { email: "A@Example.com", name: "Anu" } },
    { data: { email: "b@example.com", name: "Bobby" } },
    { data: { email: "junk", name: "Junk" } },
    { data: { email: "c@example.com", name: "" } }
  ];
  const { recipients, excluded } = buildRecipients(docs, ["B@example.com"], ENV);
  assert.equal(recipients.length, 2);
  assert.equal(excluded, 1);
  assert.equal(recipients.find((r) => r.email === "a@example.com").name, "Anu", "name filled from the duplicate row");
  assert.equal(recipients.find((r) => r.email === "c@example.com").name, "Friend", "default greeting name");
});

test("emails escape names in HTML and append an unsubscribe footer when missing", () => {
  const email = buildEmail(
    { subject: "Hi {{name}}", bodyHtml: "<p>Dear {{name}}</p>" },
    { email: "x@example.com", name: "Tom & <Jerry>" }, "Christmas", 2026, "https://u.example/unsubscribe?e=x&t=1"
  );
  assert.equal(email.subject, "Hi Tom & <Jerry>");
  assert.match(email.html, /Dear Tom &amp; &lt;Jerry&gt;/);
  assert.match(email.html, /href="https:\/\/u\.example\/unsubscribe\?e=x&amp;t=1"/);
  assert.match(email.text, /Dear Tom & <Jerry>/);

  const withLink = buildEmail({ subject: "s", bodyHtml: '<a href="{{unsubscribe_url}}">Stop</a>' }, { email: "x@example.com", name: "A" }, "", 2026, "U");
  assert.equal((withLink.html.match(/href=/g) || []).length, 1, "no second footer when the template has its own link");
});

/* ───────────── end-to-end daily run ───────────── */

test("daily run sends due active festivals once, in batches of 100, and logs it", async () => {
  const firestore = await db();
  const result = await runDue(ENV, firestore, "2026-12-25");

  assert.equal(result.due, 1, "only active + due festivals (Christmas yearly; Diwali is off; Eid not today)");
  const batches = resendCalls.filter((c) => c.path === "/emails/batch");
  assert.deepEqual(batches.map((b) => b.body.length), [100, 100, 39]);
  assert.equal(new Set(batches.map((b) => b.idempotencyKey)).size, 3, "unique idempotency key per batch");

  const first = batches[0].body[0];
  assert.equal(first.from, ENV.FROM_ADDRESS);
  assert.equal(first.to.length, 1, "each person gets their own email — no one sees other addresses");
  assert.match(first.subject, /^Merry Christmas, /);
  assert.match(first.html, /happy Christmas 2026!/);
  assert.match(first.headers["List-Unsubscribe"], /^<https:\/\/mailer\.example\.workers\.dev\/unsubscribe\?e=/);
  assert.ok(!batches.flatMap((b) => b.body).some((m) => m.to[0].toLowerCase() === "person3@example.com"), "unsubscribed person skipped");

  const xmas = decoded("festivals", "xmas");
  assert.equal(xmas.last_sent_on, "2026-12-25");
  assert.equal(xmas.last_sent_count, "239");
  assert.equal(xmas.sending_on, null);
  const log = Object.keys(store.festival_mail_log).map((id) => decoded("festival_mail_log", id));
  assert.equal(log.length, 1);
  assert.equal(log[0].sent, "239");

  // A second run the same day (duplicate cron tick / manual re-run) sends nothing.
  resendCalls = [];
  const again = await runDue(ENV, await db(), "2026-12-25");
  assert.equal(again.results[0].skipped, "already sent today");
  assert.equal(resendCalls.length, 0);
});

test("a run that loses the claim race does not send", async () => {
  const firestore = await db();
  const originalList = firestore.list.bind(firestore);
  firestore.list = async (col, mask) => {
    const docs = await originalList(col, mask);
    // Another run updates the festival between our read and our claim.
    if (col === "festivals") putDoc("festivals", "xmas", { ...decoded("festivals", "xmas"), active: true, last_status: "other run" });
    return docs;
  };
  const result = await runDue(ENV, firestore, "2026-12-25");
  assert.equal(result.results[0].skipped, "another run claimed it first");
  assert.equal(resendCalls.length, 0);
});

test("a failed Resend batch is counted as failed, not silently dropped", async () => {
  failResendBatch = 2;
  const result = await runDue(ENV, await db(), "2026-12-25");
  assert.equal(result.results[0].sent, 139);
  assert.equal(result.results[0].failed, 100);
  assert.match(decoded("festivals", "xmas").last_status, /Sent 139 of 239 — 100 failed/);
});

/* ───────────── HTTP endpoints ───────────── */

const post = (body, key = ENV.ADMIN_KEY) => worker.fetch(new Request("https://mailer.example.workers.dev/", {
  method: "POST", headers: { "Content-Type": "application/json", "X-Admin-Key": key }, body: JSON.stringify(body)
}), ENV);

test("admin API rejects a wrong key and answers ping", async () => {
  assert.equal((await post({ action: "ping" }, "wrong")).status, 401);
  const ok = await post({ action: "ping" });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).from, ENV.FROM_ADDRESS);
});

test("admin API: recipients, test send, and manual festival send", async () => {
  const r = await (await post({ action: "recipients" })).json();
  assert.equal(r.recipients.length, 239);
  assert.ok(!r.recipients.some((x) => x.email === "event-only@example.com"), "Event table is not a recipient source");
  assert.equal(r.recipients.find((x) => x.email === "person7@example.com").name, "Friend");

  const t = await post({ action: "send_test", to: "me@example.com", templateId: "tplXmas" });
  assert.equal(t.status, 200);
  const sent = resendCalls.find((c) => c.path === "/emails").body;
  assert.match(sent.subject, /^\[TEST\] Merry Christmas, Friend!/);
  assert.deepEqual(sent.to, ["me@example.com"]);

  const manual = await (await post({ action: "send_festival", festivalId: "diwali" })).json();
  assert.equal(manual.sent, 239, "Send Now works even for an inactive festival");
  const blocked = await (await post({ action: "send_festival", festivalId: "diwali" })).json();
  assert.equal(blocked.skipped, "already sent today");
});

test("admin API: send a template to selected people only", async () => {
  const res = await post({
    action: "send_template", templateId: "tplXmas", festivalName: "Diwali",
    emails: ["person1@example.com", "PERSON2@example.com", "person3@example.com", "stranger@evil.com"]
  });
  assert.equal(res.status, 200);
  const r = await res.json();
  assert.equal(r.sent, 2, "unsubscribed person3 and an address not on the list are skipped");
  assert.equal(r.skipped_not_on_list, 2);
  const batch = resendCalls.find((c) => c.path === "/emails/batch").body;
  assert.deepEqual(batch.map((m) => m.to[0]).sort(), ["person1@example.com", "person2@example.com"]);
  assert.match(batch[0].html, /happy Diwali/);
  const log = Object.keys(store.festival_mail_log).map((id) => decoded("festival_mail_log", id));
  assert.equal(log[0].trigger, "manual (selected)");

  assert.equal((await post({ action: "send_template", templateId: "tplXmas", emails: [] })).status, 400);
  assert.equal((await post({ action: "send_template", templateId: "nope", emails: ["person1@example.com"] })).status, 404);
});

test("unsubscribe link: GET asks to confirm, POST records it, bad token rejected", async () => {
  const email = "person5@example.com";
  const token = await unsubscribeToken(ENV.UNSUBSCRIBE_SECRET, email);
  const url = `https://mailer.example.workers.dev/unsubscribe?e=${encodeURIComponent(email)}&t=${token}`;

  const get = await worker.fetch(new Request(url), ENV);
  assert.equal(get.status, 200);
  assert.match(await get.text(), /Yes, unsubscribe me/);
  assert.equal(store.festival_unsubscribes[email], undefined, "GET alone never unsubscribes");

  const done = await worker.fetch(new Request(url, { method: "POST", body: "List-Unsubscribe=One-Click" }), ENV);
  assert.equal(done.status, 200);
  assert.ok(store.festival_unsubscribes[email], "POST records the unsubscribe");

  const bad = await worker.fetch(new Request(url.replace(token, "forged")), ENV);
  assert.equal(bad.status, 400);
});
