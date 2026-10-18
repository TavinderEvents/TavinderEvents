// Settings shared by the Festival Mailer admin pages. A plain script (not an
// ES module) so the pages also work when opened straight from disk.
(function () {
  // URL printed by `npx wrangler deploy` in FestivalMailer/worker.
  const WORKER_URL = "https://tavinderevents-festival-mailer.YOUR-SUBDOMAIN.workers.dev";

  // Same Firebase web config the other TavinderEvents pages use (these values
  // are public by design — access is governed by Firestore security rules).
  const firebaseConfig = {
    apiKey: "AIzaSyDAHhKZEFIm4Z1HyTRGCaqJ1NGC7KelQ38",
    authDomain: "tavinderevents.firebaseapp.com",
    projectId: "tavinderevents",
    storageBucket: "tavinderevents.firebasestorage.app",
    messagingSenderId: "62017081718",
    appId: "1:62017081718:web:503ed1151d3235f719aa57",
    measurementId: "G-7RYTW534N1"
  };

  const COLLECTIONS = {
    recipients: "festival_recipients",
    festivals: "festivals",
    templates: "festival_templates",
    unsubscribes: "festival_unsubscribes",
    log: "festival_mail_log"
  };

  const ADMIN_KEY_STORAGE = "festivalMailerAdminKey";

  function getAdminKey() {
    try { return localStorage.getItem(ADMIN_KEY_STORAGE) || ""; } catch { return ""; }
  }

  function setAdminKey(key) {
    try {
      if (key) localStorage.setItem(ADMIN_KEY_STORAGE, key);
      else localStorage.removeItem(ADMIN_KEY_STORAGE);
    } catch { /* storage blocked — the key just won't be remembered */ }
  }

  // Calls the Worker's admin API. The admin key is checked by the Worker
  // itself, so it is never written into this page's code.
  async function callWorker(payload, key = getAdminKey()) {
    const res = await fetch(WORKER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Admin-Key": key },
      body: JSON.stringify(payload)
    });
    let body = {};
    try { body = await res.json(); } catch { /* non-JSON error page */ }
    if (res.status === 401) {
      const err = new Error(body.error || "Wrong admin key");
      err.unauthorized = true;
      throw err;
    }
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    return body;
  }

  window.FestivalMailer = { WORKER_URL, firebaseConfig, COLLECTIONS, getAdminKey, setAdminKey, callWorker };
})();
