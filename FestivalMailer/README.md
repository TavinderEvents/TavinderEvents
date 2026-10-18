# Festival Mailer (TavinderEvents)

Sends festival greetings (Dussehra, Diwali, Eid, Christmas, Janmashtami,
Gurpurab, New Year…) to a recipient list **uploaded from an Excel sheet**,
using **Resend** to send and a **Cloudflare Worker** to run it on schedule.

It is completely separate from the existing daily birthday/anniversary mailer
(`sendEmails.js`, EmailJS, GitHub Actions). It doesn't change any existing
file, and it never reads or changes the `Event` collection.

```
FestivalMailer/
├── worker/                  Cloudflare Worker — the daily schedule and the sending
│   ├── src/index.js
│   ├── wrangler.toml        schedule, sender address, settings
│   └── test/                offline tests (fake Firestore + Resend)
└── admin/                   Admin pages — templates, festivals, recipients, history
    ├── login.html
    ├── festival-mailer.html
    ├── config.js            Worker URL + Firebase config
    ├── starter-content.js   ready-made templates and festival dates
    └── style.css
```

## How it works

1. You **upload your recipient list** (Excel `.xlsx`/`.xls` or `.csv`) on the
   Recipients tab. The first sheet needs a heading row with a **Name** column
   (or GName / Greet Name) and an **Email** column. The list is saved in the
   Firestore collection `festival_recipients`; each new upload **replaces** it.
2. You create **email templates** on the admin page. They are stored in the
   Firestore collection `festival_templates`.
3. You add **festivals** (name, date, template, active on/off) to the
   collection `festivals`.
4. Every day at **9:00 AM IST**, the Worker checks `festivals`. For each
   **active** festival dated today, it emails everyone on the recipient list.
   - Each person gets their own email, addressed by their name from the
     sheet (`{{name}}`).
   - Festivals with a fixed date (Christmas) can be set to **repeat every
     year**. Festivals whose date moves (Eid, Diwali, Gurpurab) need a new
     date each year.
5. You can also send any template **right away to the people you tick**, with
   **Send This Template Now** on the Email Templates tab. Only people on the
   recipient list can be sent to.
6. Each festival is sent **at most once per day**, even if the job runs twice.
   Every send is recorded in `festival_mail_log`, which you can see on the
   History tab.
7. Each email has an **Unsubscribe** link. People who use it are stored in
   `festival_unsubscribes` and skipped from then on. You can also exclude
   someone yourself on the Recipients tab.

### Template placeholders

| Placeholder | Replaced with |
|---|---|
| `{{name}}` | the person's name from the Excel sheet (or "Friend" if blank) |
| `{{festival}}` | the festival's name, e.g. "Eid al-Fitr" |
| `{{year}}` | the current year |
| `{{email}}` | the recipient's email |
| `{{unsubscribe_url}}` | their personal unsubscribe link. If a template doesn't include it, a small unsubscribe line is added automatically |

## One-time setup

### 1. Resend: verify the sending domain (DNS in Cloudflare)

Emails are sent from **`greetings@tavinderarora.com`** (`FROM_ADDRESS` in
`worker/wrangler.toml`). Resend only sends from a domain you have verified, so:

1. **Register `tavinderarora.com`** if you haven't yet. As of 2 October 2026
   it was not registered. Cloudflare sells domains at cost under
   **Domain Registration → Register Domains**, and registering it there puts
   its DNS in Cloudflare automatically. If you register it somewhere else,
   add it to Cloudflare (**Add a domain**) and change the nameservers at your
   registrar to the two Cloudflare gives you.
2. In Resend, go to **Domains → Add Domain** and enter `tavinderarora.com`.
   You can add it to the same Resend account that already sends for
   sikhsinindia.com.
3. Resend shows several DNS records: a TXT record at
   `resend._domainkey` (DKIM), and an MX and a TXT record at `send` (SPF).
   In **Cloudflare → tavinderarora.com → DNS → Records**, add each one exactly
   as shown. Set every record to **DNS only** (grey cloud), not proxied.
4. Add a DMARC TXT record: name `_dmarc`, value `v=DMARC1; p=none;`. Gmail
   and Yahoo expect this for bulk mail.
5. Back in Resend, click **Verify**. It usually turns green within a few
   minutes. Until it does, sends fail with a "domain not verified" error.

These records only cover **sending**. If you want replies to reach a real
inbox, either set `REPLY_TO` to an address you already use, or set up
receiving mail for `@tavinderarora.com` (for example with Cloudflare Email
Routing, which forwards it to your Gmail).

You also need a **Resend API key** (Resend → API Keys → Create, with sending
access).

### 2. Firebase service account

The Worker needs a key to read and write Firestore:

1. Open Firebase Console → **tavinderevents** → ⚙ Project settings →
   **Service accounts**.
2. Click **Generate new private key**. A JSON file downloads. Keep it private.
   The existing GitHub secret `FIREBASE_SERVICE_ACCOUNT_KEY` is a base64 copy
   of a key like this, so you can reuse that same key if you still have the
   file.

### 3. Deploy the Worker

From `FestivalMailer/worker`:

```bash
npx wrangler login
```

```bash
npx wrangler deploy
```

The deploy prints the Worker's URL, e.g.
`https://tavinderevents-festival-mailer.<your-subdomain>.workers.dev`.
Put that URL in **both**:
- `WORKER_URL` in `worker/wrangler.toml`
- `WORKER_URL` in `admin/config.js`

Then add the four secrets. Each command asks you to paste the value:

```bash
npx wrangler secret put RESEND_API_KEY
```

```bash
npx wrangler secret put FIREBASE_SERVICE_ACCOUNT
```

(For this one, paste the **entire contents** of the service-account JSON file.)

```bash
npx wrangler secret put ADMIN_KEY
```

```bash
npx wrangler secret put UNSUBSCRIBE_SECRET
```

For `ADMIN_KEY` and `UNSUBSCRIBE_SECRET`, use long random strings (for
example from a password manager). `ADMIN_KEY` is what you type to log in to
the admin page.

Deploy once more so the Worker picks up the real `WORKER_URL`:

```bash
npx wrangler deploy
```

### 4. Open the admin page

Open `admin/login.html` in a browser. Double-clicking the file works, or you
can host the `admin` folder anywhere your other pages live. Log in with your
`ADMIN_KEY`, then:

1. **Recipients → Upload Recipient List (Excel)**, then **Save as Recipient
   List**.
2. **Festivals → Add Missing Starter Templates & Festivals** (optional). This
   adds 9 ready-made templates (Dussehra, Diwali, Eid, Christmas, Janmashtami,
   Gurpurab, New Year, Lohri, Holi) and 10 festivals, all **switched off**.
   Only ones you don't already have (by name) are added, so it is safe to
   click again later.
3. Check each festival's date. Eid dates depend on the moon sighting.
4. On the **Email Templates** tab, open a template and use **Send Test to
   Me**.
5. Click **Switch On** for each festival you want sent automatically.

## Settings (`worker/wrangler.toml`)

| Setting | Meaning |
|---|---|
| `crons` | When the daily check runs. `30 3 * * *` = 03:30 UTC = 9:00 AM IST |
| `FROM_ADDRESS` | Sender name and address (must be on a Resend-verified domain) |
| `REPLY_TO` | Optional address that replies go to |
| `DEFAULT_GREETING_NAME` | Used for `{{name}}` when `To_Gname` is blank |

After changing settings, run `npx wrangler deploy` again.

## Good to know

- **Resend limits:** the free plan allows **100 emails a day and 3,000 a
  month**. A festival goes to every recipient at once, so if you have more
  than 100 people, either upgrade the Resend plan or the send will partly
  fail. Failures show on the History tab.
- **Send Now** on a festival sends immediately, even if the festival is
  switched off. If it was already sent today, the page warns you before
  sending again.
- **Logs:** run `npx wrangler tail` in `worker/` to watch the Worker live, or
  open Cloudflare dashboard → Workers → tavinderevents-festival-mailer →
  Logs.
- **Security:** sending (test, Send Now, Run Today's Check) needs the admin
  key, which only the Worker knows. Templates and festivals are edited
  directly in Firestore, the same way the other TavinderEvents pages edit
  `Event`, so they are protected only by your Firestore security rules. The
  recipient list is saved the same way.
- **Tests:** `node --test` in `worker/` runs the offline tests. They use a
  fake Firestore and a fake Resend, so no email is sent.
