/* Starter templates and festivals, added from the admin page with
   "Add Starter Templates & Festivals". Everything here is just a starting
   point — edit freely afterwards. Festivals are added INACTIVE so nothing is
   ever sent until you review the date and switch it on.

   Email HTML uses tables + inline styles because email clients (Gmail,
   Outlook) ignore <style> blocks and modern CSS layout. */

function greetingCard({ emoji, heading, colorTop, colorBottom, accent, message, closing }) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f1ea;padding:24px 0;">
<tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:10px;overflow:hidden;font-family:Georgia,'Times New Roman',serif;">
<tr><td align="center" style="background:${colorTop};background-image:linear-gradient(160deg,${colorTop},${colorBottom});padding:40px 24px;">
<div style="font-size:54px;line-height:1;">${emoji}</div>
<div style="font-size:32px;font-weight:bold;color:#ffffff;margin-top:14px;">${heading}</div>
<div style="width:60px;height:3px;background:${accent};margin:16px auto 0;"></div>
</td></tr>
<tr><td style="padding:32px 36px 12px;font-size:17px;line-height:1.6;color:#333333;">
<p style="margin:0 0 16px;">Dear {{name}},</p>
${message.map((p) => `<p style="margin:0 0 16px;">${p}</p>`).join("\n")}
</td></tr>
<tr><td style="padding:0 36px 32px;font-size:17px;line-height:1.6;color:#333333;">
<p style="margin:0;">${closing}</p>
<p style="margin:6px 0 0;font-weight:bold;color:${colorTop};">Tavinder Arora &amp; Family</p>
</td></tr>
</table>
<div style="max-width:600px;margin:14px auto 0;text-align:center;font-family:Arial,sans-serif;font-size:11px;color:#999999;">
You are receiving this festival greeting from Tavinder Arora. <a href="{{unsubscribe_url}}" style="color:#999999;">Unsubscribe</a>
</div>
</td></tr>
</table>`;
}

window.STARTER_TEMPLATES = [
  {
    key: "christmas",
    name: "Christmas Greetings",
    subject: "Merry Christmas, {{name}}! 🎄",
    bodyHtml: greetingCard({
      emoji: "🎄", heading: "Merry Christmas", colorTop: "#9b1c1c", colorBottom: "#14532d", accent: "#facc15",
      message: [
        "Wishing you and your family a joyful Christmas filled with warmth, laughter and the company of the people you love.",
        "May this season bring peace to your home and happiness to your heart, and may the year ahead be full of blessings."
      ],
      closing: "Warm wishes,"
    })
  },
  {
    key: "newyear",
    name: "New Year Greetings",
    subject: "Happy New Year {{year}}, {{name}}! ✨",
    bodyHtml: greetingCard({
      emoji: "🎆", heading: "Happy New Year {{year}}", colorTop: "#1e1b4b", colorBottom: "#7c3aed", accent: "#fbbf24",
      message: [
        "As a new year begins, I want to thank you for being part of my life.",
        "May {{year}} bring you good health, success in everything you set out to do, and many reasons to smile."
      ],
      closing: "With best wishes,"
    })
  },
  {
    key: "eid",
    name: "Eid Mubarak",
    subject: "Eid Mubarak, {{name}}! 🌙",
    bodyHtml: greetingCard({
      emoji: "🌙", heading: "Eid Mubarak", colorTop: "#065f46", colorBottom: "#0f766e", accent: "#fcd34d",
      message: [
        "Warm wishes to you and your loved ones on the joyous occasion of {{festival}}.",
        "May this blessed day bring peace, prosperity and happiness to your home, and may your prayers be answered."
      ],
      closing: "Eid Mubarak and warm regards,"
    })
  },
  {
    key: "diwali",
    name: "Diwali Greetings",
    subject: "Happy Diwali, {{name}}! 🪔",
    bodyHtml: greetingCard({
      emoji: "🪔", heading: "Happy Diwali", colorTop: "#9a3412", colorBottom: "#b45309", accent: "#fde68a",
      message: [
        "May the festival of lights fill your home with joy, your heart with peace and your year with prosperity.",
        "Wishing you and your family a bright, safe and happy Diwali."
      ],
      closing: "Warm wishes,"
    })
  },
  {
    key: "gurpurab",
    name: "Gurpurab Greetings",
    subject: "Gurpurab di lakh lakh vadhaiyan, {{name}} 🙏",
    bodyHtml: greetingCard({
      emoji: "☬", heading: "Happy Gurpurab", colorTop: "#1e3a8a", colorBottom: "#c2410c", accent: "#fdba74",
      message: [
        "Heartfelt greetings to you and your family on {{festival}}.",
        "May Guru Sahib's teachings of love, equality and seva guide us all, and may Waheguru bless your home with chardi kala."
      ],
      closing: "Waheguru Ji Ka Khalsa, Waheguru Ji Ki Fateh,"
    })
  },
  {
    key: "lohri",
    name: "Lohri Greetings",
    subject: "Happy Lohri, {{name}}! 🔥",
    bodyHtml: greetingCard({
      emoji: "🔥", heading: "Happy Lohri", colorTop: "#b91c1c", colorBottom: "#ea580c", accent: "#fde047",
      message: [
        "Wishing you a warm and joyful Lohri with family, friends, music and bonfire celebrations.",
        "May the sacred fire bring happiness, prosperity and a bountiful year ahead."
      ],
      closing: "Lohri diyan lakh lakh vadhaiyan,"
    })
  },
  {
    key: "holi",
    name: "Holi Greetings",
    subject: "Happy Holi, {{name}}! 🎨",
    bodyHtml: greetingCard({
      emoji: "🎨", heading: "Happy Holi", colorTop: "#be185d", colorBottom: "#7c3aed", accent: "#facc15",
      message: [
        "May this festival of colours fill your life with happiness, love and laughter.",
        "Wishing you and your family a vibrant and joyful Holi."
      ],
      closing: "Warm wishes,"
    })
  }
];

/* Dates for festivals that follow a lunar calendar (Eid, Diwali, Gurpurab,
   Holi) move every year, and Eid depends on the moon sighting — CHECK each
   date before switching a festival on. Fixed-date festivals repeat yearly. */
window.STARTER_FESTIVALS = [
  { name: "Diwali", date: "2026-11-08", recurring_yearly: false, templateKey: "diwali", notes: "Check date" },
  { name: "Guru Nanak Dev Ji Gurpurab", date: "2026-11-24", recurring_yearly: false, templateKey: "gurpurab", notes: "Check date" },
  { name: "Christmas", date: "2026-12-25", recurring_yearly: true, templateKey: "christmas", notes: "" },
  { name: "New Year", date: "2027-01-01", recurring_yearly: true, templateKey: "newyear", notes: "" },
  { name: "Lohri", date: "2027-01-13", recurring_yearly: true, templateKey: "lohri", notes: "Usually 13 January" },
  { name: "Eid al-Fitr", date: "2027-03-10", recurring_yearly: false, templateKey: "eid", notes: "Approximate — depends on moon sighting" },
  { name: "Holi", date: "2027-03-22", recurring_yearly: false, templateKey: "holi", notes: "Check date" },
  { name: "Eid al-Adha", date: "2027-05-17", recurring_yearly: false, templateKey: "eid", notes: "Approximate — depends on moon sighting" }
];
