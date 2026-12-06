(() => {
"use strict";
const slug = "shiwakezaru";
const keyPrefix = "shiwakezaru:play-start-handoff:v1:";
const sharedURL = "https://chameleonjp-lab.github.io/chameleonjp_lab/play-start.js";
const official = "https://chameleonjp-lab.github.io/shiwakezaru/";
const pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function createPlayStartHandoff(win, {
  enabled = win.location.origin + win.location.pathname.replace(/index\.html$/, "") === official,
  batchEnabled = false,
  now = Date.now,
  load = attempt => import(/* @vite-ignore */ sharedURL + "?handoff=shiwakezaru-v1-" + attempt),
} = {}) {
  if (!enabled) return {record() {}, flush() {}};
  const memory = new Map();
  let module;
  let task;
  let timer;
  let retryAt = 0;
  let failures = 0;
  let imports = 0;
  let followup = false;
  function report(code) {
    try { win.dispatchEvent(new CustomEvent("shiwakezaru-count-warning", {detail:{code}})); } catch {}
  }
  function readReceipt(raw) {
    if (raw === null) return null;
    const parsed = JSON.parse(raw);
    const startedAt = typeof parsed === "number" ? parsed : parsed?.startedAt;
    if (!Number.isSafeInteger(startedAt) || startedAt < 0) throw new Error("Invalid start");
    return {startedAt, legacyAttempted:parsed?.legacyAttempted === true};
  }
  function persist(id, receipt) {
    try {
      const serialized = JSON.stringify(receipt);
      win.localStorage.setItem(keyPrefix + id, serialized);
      return win.localStorage.getItem(keyPrefix + id) === serialized;
    } catch { report("start_storage_write_failed"); }
    return false;
  }
  function remember(id, receipt) {
    const previous = memory.get(id);
    memory.set(id, {startedAt:previous?.startedAt ?? receipt.startedAt,
      legacyAttempted:previous?.legacyAttempted === true || receipt.legacyAttempted});
  }
  function recover() {
    try {
      const storage = win.localStorage;
      for (const key of Array.from({length:storage.length}, (_, pos) => storage.key(pos))) {
        if (!key?.startsWith(keyPrefix)) continue;
        const id = key.slice(keyPrefix.length);
        try {
          const receipt = readReceipt(storage.getItem(key));
          if (pattern.test(id) && receipt) remember(id,receipt);
          else if (receipt) report("invalid_start_retained");
        } catch { report("invalid_start_retained"); }
      }
    } catch { report("start_storage_read_failed"); }
  }
  function record(existing, startedAt = now()) {
    let id = existing;
    try { if (!id) id = win.crypto.randomUUID(); } catch {}
    if (!pattern.test(id ?? "") || !Number.isSafeInteger(startedAt) || startedAt < 0) { report("start_identity_unavailable"); return; }
    let raw = null;
    try { raw = win.localStorage.getItem(keyPrefix + id); }
    catch { report("start_storage_read_failed"); }
    try {
      const receipt = readReceipt(raw);
      if (receipt) remember(id,receipt);
    } catch { report("invalid_start_retained"); return; }
    if (memory.has(id) && memory.get(id).startedAt !== startedAt) {
      report("start_identity_conflict");
      return;
    }
    if (!memory.has(id)) {
      const receipt = {startedAt, legacyAttempted:!batchEnabled};
      memory.set(id,receipt);
      persist(id,receipt);
    }
    void flush();
  }
  function needsSharedResume() {
    if (module) return false;
    try {
      if (win.localStorage.getItem("chameleonjp-lab:play-start-batch-used:v2") === "1") return true;
      for (let i=0; i<win.localStorage.length; i++) {
        const key=win.localStorage.key(i);
        if (key?.startsWith("chameleonjp-lab:play-start:v1:")
          || key?.startsWith("chameleonjp-lab:play-start-retained:v2:")
          || key?.startsWith("chameleonjp-lab:play-start-batch-ingress:v2:")) return true;
      }
    } catch { /* A browser with restricted storage should still load the game. */ }
    return false;
  }
  function arm() {
    if ((memory.size || needsSharedResume()) && win.navigator.onLine !== false)
      timer = win.setTimeout(flush, Math.max(1000, retryAt-now()));
  }
  function flush() {
    if (task) { followup = true; return task; }
    win.clearTimeout(timer);
    recover();
    if (win.navigator.onLine === false || (!memory.size && !needsSharedResume())) return;
    if (now() < retryAt) { arm(); return; }
    task = (async () => {
      module ??= await load(imports);
      if (typeof module.recordPlayStart !== "function") throw new Error("Shared handoff export unavailable");
      if (module.PLAY_START_DURABLE_HANDOFF !== 1) {
        // An ambiguous pre-#125 module may invent another UUID. Keep the
        // sole receipt until the current shared module can honor ownership.
        throw new Error("Shared durable acknowledgement unavailable");
      }
      for (const id of memory.keys()) {
        const handoff = async () => {
          try {
            const latest = readReceipt(win.localStorage.getItem(keyPrefix + id));
            if (latest) remember(id,latest);
          } catch { report("start_storage_read_failed"); }
          const receipt = memory.get(id);
          if (!receipt) return;
          if (!persist(id, receipt)) throw new Error("Game receipt readback unavailable");
          const request = {id,mode:"default",startedAt:receipt.startedAt};
          if (receipt.legacyAttempted) request.legacyOwned = true;
          if (await module.recordPlayStart(slug,request) !== true)
            throw new Error("Shared durable acknowledgement unavailable");
          // Clear only this copy, after the shared code proved durable ownership.
          try { win.localStorage.removeItem(keyPrefix + id); }
          catch { report("start_storage_cleanup_failed"); }
          memory.delete(id);
        };
        if (win.navigator.locks?.request)
          await win.navigator.locks.request(keyPrefix+id,{ifAvailable:true},lock=>lock ? handoff() : undefined);
        else await handoff();
      }
      failures = 0;
      retryAt = 0;
    })().catch(() => {
      failures=Math.min(6,failures+1);
      retryAt=now()+Math.min(15*60_000,15_000*2**failures);
      // A failed module load can stick to its URL in the browser module map.
      // A new URL is attempted only after the backoff (never per game frame).
      imports++;
      module=undefined;
      report("start_handoff_deferred");
    }).finally(() => {
      task=undefined;
      if (followup) { followup=false; void flush(); }
      else arm();
    });
    return task;
  }
  win.addEventListener("online", flush);
  win.addEventListener("pageshow", flush);
  win.addEventListener("pagehide", flush);
  void flush();
  return {record, flush};
}

window.ShiwakezaruStartHandoff = createPlayStartHandoff;
})();
