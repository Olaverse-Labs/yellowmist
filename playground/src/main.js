// The playground page: one tab per task, all model work in a Web Worker.
const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
let seq = 0;
const pending = new Map();
worker.onmessage = (e) => { const p = pending.get(e.data.id); pending.delete(e.data.id); p?.(e.data); };
const call = (op, args) => new Promise((res) => { const id = ++seq; pending.set(id, res); worker.postMessage({ id, op, args }); });

const TASKS = {
  punct: {
    name: "Punctuation", lang: "yor_Latn",
    about: "Puts back punctuation and capitals in text that has none, such as speech-to-text output, in each language's own marks.",
    examples: { yor_Latn: "e kaaro bawo ni ise ati ebi re mo nireti pe gbogbo nkan n lo daadaa", hau_Latn: "sannu da zuwa yaya aiki ina fatan kana lafiya zan zo gobe da safe",
                hin_Deva: "आज मौसम बहुत अच्छा है क्या तुम बाहर चलोगे", arb_Arab: "مرحبا كيف حالك اليوم هل انت بخير", eng_Latn: "hello how are you i hope you are doing well we will meet tomorrow at the office" },
  },
  switch: {
    name: "Language of every word", lang: "hin_Latn", second: "eng_Latn",
    about: "Tells you the language of every word in mixed text. Name the languages your user writes for the best results.",
    examples: { hin_Latn: "Yaar aaj office mein bahut meetings thi", swh_Latn: "Niko busy sana leo, nitakupigia baadaye", fil_Latn: "Grabe ang traffic kanina, sobrang late ako",
                spa_Latn: "Voy al store, ¿necesitas something?", yor_Latn: "Mo ti send message si e, ṣé o ti check email rẹ?" },
  },
  segment: {
    name: "Word boundaries", lang: "tha_Thai",
    about: "Finds the words in Thai, Lao, Khmer and Burmese, which are written without spaces between words.",
    examples: { tha_Thai: "ภาษาไทยไม่มีช่องว่างระหว่างคำ", lao_Laoo: "ຂ້ອຍຮັກພາສາລາວຫຼາຍ", khm_Khmr: "ខ្ញុំស្រលាញ់ភាសាខ្មែរ", mya_Mymr: "မင်္ဂလာပါ ကျွန်တော်နေကောင်းပါတယ်" },
  },
  suggest: {
    name: "Next word", lang: "eng_Latn", live: true, beta: true,
    about: "Suggests the next word or phrase as you type (beta). Type in the box: the grey text is the suggestion.",
    examples: { eng_Latn: "Thank you very much for your", swh_Latn: "Nitakupigia simu bada", hau_Latn: "Ina kwana, yaya ai", spa_Latn: "Muchas gracias por tu" },
  },
  mend: {
    name: "Autocorrect", lang: "yor_Latn", beta: true,
    about: "Fixes typos and puts back missing tone marks and accents (beta). The first run downloads about 12 MB.",
    examples: { yor_Latn: "Mo fe lo si oja lati ra eja ati eran", vie_Latn: "Toi muon di cho mua ca va thit", fra_Latn: "Je suis tres contant de vous voir aujourdhui",
                deu_Latn: "Ich freue mich sehr, Sie heute zu sehn", hau_Latn: "Ina so in tafi kasuwa gobe" },
  },
};

const $ = (id) => document.getElementById(id);
let task = "punct";
const langCache = {};

function esc(s) { return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]); }
function status(msg, kind = "") { $("status").textContent = msg; $("status").className = "status " + kind; }

const names = (() => { try { return new Intl.DisplayNames(["en"], { type: "language" }); } catch { return null; } })();
function langName(label) {
  const [code, script] = label.split("_");
  let n = null;
  try { n = names?.of(code); } catch { /* not a code the browser knows */ }
  return n && /^\p{Lu}/u.test(n) && n.toLowerCase() !== code ? `${n} (${label})` : label;   // browsers echo unknown codes
}

async function loadLangs() {
  const t = task;                                   // the tab can change while the list loads
  if (!langCache[t]) {
    const r = await call("languages", { task: t === "suggest" ? "glide" : t });
    const labels = r.ok ? r.r : [];
    langCache[t] = labels.map((l) => [l, langName(l)]).sort((x, y) => x[1].localeCompare(y[1]));
  }
  if (t !== task) return;
  const opts = langCache[t].map(([l, n]) => `<option value="${l}">${esc(n)}</option>`).join("");
  $("lang").innerHTML = opts;
  $("langs2").innerHTML = opts;
}

function setLang(id, value) {
  const el = $(id);
  if (value && ![...el.options].some((o) => o.value === value)) el.insertAdjacentHTML("afterbegin", `<option value="${value}">${esc(langName(value))}</option>`);
  el.value = value;
}

function selectTask(t) {
  task = t;
  clearTimeout(timer); liveSeq++; runSeq++;      // results still in flight belong to the old tab: drop them
  const T = TASKS[t];
  document.querySelectorAll("#tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.task === t)));
  $("about").textContent = T.about;
  const two = t === "switch";
  $("langs2").hidden = $("langs2-label").hidden = !two;
  $("eager-label").hidden = !(t === "suggest" || t === "mend" || t === "switch");
  $("eager-text").textContent = t === "switch" ? "Switches" : t === "mend" ? "Corrections" : "Suggestions";
  $("eager").value = "0.5";
  $("input").value = T.examples[T.lang] ?? "";
  $("output").innerHTML = "";
  $("run").hidden = !!T.live || !!T.soon;
  $("example").hidden = !!T.soon;
  status("");
  loadLangs().then(() => {
    if (task !== t) return;
    setLang("lang", T.lang);
    if (two) setLang("langs2", T.second);
    if (T.live) runSuggest();
  });
}

const COLORS = ["c0", "c1", "c2", "c3", "c4"];

function render(r) {
  const out = $("output");
  if (task === "punct") out.innerHTML = `<p class="big">${esc(r)}</p>`;
  else if (task === "segment") out.innerHTML = `<p class="big">${r.map((w, i) => `<span class="word w${i % 5}">${esc(w)}</span>`).join("")}</p>`;
  else if (task === "switch") {
    const langs = [...new Set(r.map((w) => w.lang))];
    out.innerHTML = `<p class="big">${r.map((w) => `<span class="tag ${COLORS[langs.indexOf(w.lang) % COLORS.length]}" title="${w.lang} · ${(w.score * 100).toFixed(0)}%">${esc(w.text)}<small>${w.lang.split("_")[0]}</small></span>`).join(" ")}</p>`;
  } else if (task === "mend") {
    const a = $("input").value.trim().split(/\s+/), b = r.suggestion.split(/\s+/);
    const words = b.map((w, i) => (w !== a[i] ? `<mark title="was: ${esc(a[i] ?? "")}">${esc(w)}</mark>` : esc(w))).join(" ");
    out.innerHTML = `<p class="big">${words}</p><p class="note">${r.mode === "auto" ? "Applied automatically for this language." : r.mode === "suggest" ? "This language is in suggest mode: an app would offer these changes, not apply them." : "Autocorrect is off for this language; shown for reference."}</p>`;
  }
}

let runSeq = 0;
async function run() {
  const my = ++runSeq, forTask = task;
  const text = $("input").value;
  const lang = $("lang").value.trim();
  const args = task === "switch" ? { text, langs: [lang, $("langs2").value.trim()].filter(Boolean), sensitivity: Number($("eager").value) }
    : task === "mend" ? { text, lang, eagerness: Number($("eager").value) } : { text, lang };
  status("Running… (the first run downloads the model, about 15 MB)");
  $("run").disabled = true;
  const r = await call(task, args);
  if (forTask === task) $("run").disabled = false;
  if (my !== runSeq || forTask !== task) return;   // a newer run or another tab: this result is stale
  if (!r.ok) { status(r.error, "err"); return; }
  status(`${r.ms} ms`);
  render(r.r);
}

var timer = null, liveSeq = 0;
function runSuggest() {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const my = ++liveSeq;
    const text = $("input").value;
    status("Thinking…");
    const r = await call("suggest", { text, lang: $("lang").value.trim(), eagerness: Number($("eager").value) });
    if (my !== liveSeq) return;
    if (!r.ok) { status(r.error, "err"); return; }
    status(`${r.ms} ms${r.r.source ? " · " + r.r.source : ""}`);
    $("output").innerHTML = `<p class="big">${esc(text)}<span class="ghosttext">${esc(r.r.text)}</span></p><p class="note">${r.r.text ? "Press Tab in a real keyboard to accept." : "No suggestion confident enough to show."}</p>`;
  }, 250);
}

$("tabs").innerHTML = Object.entries(TASKS).map(([k, T]) => `<button role="tab" data-task="${k}">${T.name}${T.beta ? ' <em>beta</em>' : T.soon ? ' <em>soon</em>' : ""}</button>`).join("");
$("tabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) selectTask(b.dataset.task); });
$("run").addEventListener("click", run);
$("example").addEventListener("click", () => {
  const T = TASKS[task]; const keys = Object.keys(T.examples);
  const next = keys[(keys.indexOf($("lang").value) + 1) % keys.length];
  setLang("lang", next); $("input").value = T.examples[next];
  if (T.live) runSuggest(); else run();
});
$("input").addEventListener("input", () => { if (TASKS[task].live) runSuggest(); });
$("eager").addEventListener("input", () => {
  if (TASKS[task].live) runSuggest(); else if ((task === "mend" || task === "switch") && $("output").innerHTML) run();
});
$("lang").addEventListener("change", () => {
  const T = TASKS[task], ex = T.examples[$("lang").value];
  if (ex) $("input").value = ex;
  $("output").innerHTML = ""; status("");
  if (T.live) runSuggest();
});
$("input").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) run(); });
$("token").value = localStorage.getItem("ym-token") ?? "";
$("token").addEventListener("change", () => { localStorage.setItem("ym-token", $("token").value.trim()); call("config", { token: $("token").value.trim() }); });
call("config", { token: $("token").value.trim() }).then(() => selectTask("punct"));
