// The playground: a TipTap editor with the yellowmist-tiptap plugin. All model work runs in a Web Worker.
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { YellowMist, acceptFix, ignoreFix, applyCorrections } from "yellowmist-tiptap";

const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
let seq = 0;
const pending = new Map();
worker.onmessage = (e) => { const p = pending.get(e.data.id); pending.delete(e.data.id); p?.(e.data); };
const call = (op, args) => new Promise((res) => { const id = ++seq; pending.set(id, res); worker.postMessage({ id, op, args }); });
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const lang = () => $("lang").value;
const eager = () => Number($("eager").value);
const kinds = () => [...document.querySelectorAll('input[name="kind"]:checked')].map((x) => x.value);
function status(msg, kind = "") { $("status").textContent = msg; $("status").className = kind; }

const EXAMPLES = {
  yor_Latn: "Mo fe lo si oja lati ra eja ati eran. Se o ti jeun",
  eng_Latn: "I recieve teh letter yesterday and it was grate to hear from you. Let me know if you have any ques",
  vie_Latn: "Toi muon di cho mua ca va thit vao sang mai",
  fra_Latn: "Je suis tres contant de vous voir aujourdhui. Merci beaucoup pour votre",
  hau_Latn: "Ina so in tafi kasuwa gobe da safe. Ina kwana, yaya",
  swh_Latn: "habari yako rafiki natumaini uko salama nitakupigia simu bada",
  deu_Latn: "Ich freue mich sehr, Sie heute zu sehn. Vielen Dank für Ihre",
  hin_Deva: "आज मौसम बहुत अच्छा है क्या तुम बाहर चलोगे",
  tha_Thai: "ภาษาไทยไม่มีช่องว่างระหว่างคำ",
};

// the plugin's client: every call goes to the worker; switched-off features answer "nothing"
const unwrap = (r) => { if (!r.ok) throw new Error(r.error); timing(r); return r.r; };
function timing(r) { status(`${r.op === "check" ? "autocorrect" : r.op === "suggest" ? "suggestion" : r.op} · ${r.ms} ms`); }
const client = {
  suggest: async (text, l, opts) => $("on-suggest").checked ? unwrap(await call("suggest", { text, lang: l, opts })) : { text: "", source: "", score: 0 },
  mend: async (text, l, opts) => unwrap(await call("mend", { text, lang: l, opts })),
  check: async (text, l, opts) => $("on-mend").checked && opts?.kinds?.length !== 0 ? unwrap(await call("check", { text, lang: l, opts })) : [],
  punct: async (text, l) => unwrap(await call("punct", { text, lang: l })),
  ignore: async (word, l) => { const r = await call("ignore", { word, lang: l }); showIgnored(r.ok ? r.r : []); },
};

const options = {
  lang, client, eagerness: eager, kinds, fallback: () => $("fallback").checked,
  suggestDelay: 250, correctDelay: 700,
  onError: (e) => status(String(e?.message ?? e), "err"),
  onFixClick: (fix, rect, view) => openMenu(fix, rect, view),
};

const editor = new Editor({
  element: $("editor"),
  extensions: [StarterKit, YellowMist.configure(options)],
  content: `<p>${esc(EXAMPLES.yor_Latn)}</p>`,
  onUpdate: () => { closeMenu(); count(); },
  // the click that opens the menu also puts the cursor in the word: only a cursor moved off the word closes it
  onSelectionUpdate: ({ editor: ed }) => {
    const { from, to } = ed.state.selection;
    if (!openFix || from < openFix.from || to > openFix.to) closeMenu();
  },
});

// --- the fix menu --------------------------------------------------------------------------------------------------
const KIND = { spelling: "Spelling", context: "Wrong word", accents: "Tone marks / accents" };
let openFix = null;
function openMenu(fix, rect, view) {
  openFix = fix;
  const m = $("menu");
  m.innerHTML = `<div class="menu-kind k-${fix.kind ?? "spelling"}">${esc(KIND[fix.kind] ?? "Suggestion")}</div>
    <button class="menu-fix" data-act="accept"><s>${esc(fix.before)}</s> → <b>${esc(fix.after)}</b></button>
    <button class="menu-ignore" data-act="ignore">Ignore "${esc(fix.before)}"</button>`;
  m.hidden = false;
  const top = rect.bottom + window.scrollY + 6, left = Math.min(rect.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - m.offsetWidth - 12);
  m.style.top = `${top}px`; m.style.left = `${Math.max(8, left)}px`;
  m.onclick = async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    closeMenu();
    if (b.dataset.act === "accept") acceptFix(view, fix);
    else await ignoreFix(view, fix, options);
    view.focus();
  };
}
function closeMenu() { $("menu").hidden = true; openFix = null; }
document.addEventListener("mousedown", (e) => { if (!$("menu").contains(e.target) && !e.target.closest(".ym-mend")) closeMenu(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });

// --- toolbar -----------------------------------------------------------------------------------------------------
const CMDS = {
  bold: () => editor.chain().focus().toggleBold().run(), italic: () => editor.chain().focus().toggleItalic().run(),
  strike: () => editor.chain().focus().toggleStrike().run(), h1: () => editor.chain().focus().toggleHeading({ level: 1 }).run(),
  h2: () => editor.chain().focus().toggleHeading({ level: 2 }).run(), bullet: () => editor.chain().focus().toggleBulletList().run(),
  ordered: () => editor.chain().focus().toggleOrderedList().run(), undo: () => editor.chain().focus().undo().run(),
  redo: () => editor.chain().focus().redo().run(),
};
document.querySelectorAll("[data-cmd]").forEach((b) => b.addEventListener("click", () => CMDS[b.dataset.cmd]()));
editor.on("transaction", () => document.querySelectorAll("[data-cmd]").forEach((b) => {
  const c = b.dataset.cmd, on = c === "h1" ? editor.isActive("heading", { level: 1 }) : c === "h2" ? editor.isActive("heading", { level: 2 })
    : c === "bullet" ? editor.isActive("bulletList") : c === "ordered" ? editor.isActive("orderedList") : editor.isActive(c);
  b.classList.toggle("on", !!on);
}));

$("punct").onclick = () => { status("Punctuating… (the first run downloads the model)"); editor.chain().focus().restorePunctuation().run(); };
$("fixall").onclick = () => { const n = applyCorrections(editor.view); status(n ? `${n} fix${n > 1 ? "es" : ""} accepted` : "No underlined fixes"); editor.commands.focus(); };

function paragraph() {
  const { $from } = editor.state.selection;
  return $from.parent.isTextblock ? $from.parent.textContent : editor.getText();
}
function inspector(title, html) { $("inspector-title").textContent = title; $("inspector-body").innerHTML = html; $("inspector").hidden = false; }
$("inspector-close").onclick = () => { $("inspector").hidden = true; };

const COLORS = ["c0", "c1", "c2", "c3", "c4"];
$("langs").onclick = async () => {
  const text = paragraph(); if (!text.trim()) return;
  status("Finding the language of every word…");
  const l = lang(), with2 = l.startsWith("eng_") ? [l] : [l, "eng_Latn"];
  let r = await call("switch", { text, langs: with2, sensitivity: eager() });
  if (!r.ok) r = await call("switch", { text, langs: [], sensitivity: eager() });       // e.g. a script with no English model
  if (!r.ok) { status(r.error, "err"); return; }
  timing(r);
  const ls = [...new Set(r.r.map((w) => w.lang))];
  inspector("Language of every word", `<p class="big">${r.r.map((w) => `<span class="tag ${COLORS[ls.indexOf(w.lang) % 5]}" title="${w.lang} · ${(w.score * 100).toFixed(0)}%">${esc(w.text)}<small>${w.lang}</small></span>`).join(" ")}</p>
    <p class="note">Among ${with2.join(" and ")} (the editor's language, plus English). Your app passes the languages its user writes.</p>`);
};
$("segment").onclick = async () => {
  const text = paragraph(); if (!text.trim()) return;
  const l = ["tha_Thai", "lao_Laoo", "khm_Khmr", "mya_Mymr"].includes(lang()) ? lang() : null;
  if (!l) { inspector("Word breaks", `<p class="note">Word breaks are for Thai, Lao, Khmer and Burmese: choose one of them as the language (try Example ↻ until Thai).</p>`); return; }
  status("Finding word boundaries…");
  const r = await call("segment", { text, lang: l });
  if (!r.ok) { status(r.error, "err"); return; }
  timing(r);
  inspector("Word breaks", `<p class="big">${r.r.map((w, i) => `<span class="word w${i % 5}">${esc(w)}</span>`).join("")}</p>`);
};

// --- language, settings, examples --------------------------------------------------------------------------------
const names = (() => { try { return new Intl.DisplayNames(["en"], { type: "language" }); } catch { return null; } })();
function langName(label) {
  const code = label.split("_")[0];
  let n = null;
  try { n = names?.of(code); } catch { /* unknown code */ }
  return n && /^\p{Lu}/u.test(n) && n.toLowerCase() !== code ? `${n} (${label})` : label;
}
async function loadLangs() {
  const [g, m, p] = await Promise.all(["glide", "mend", "punct"].map((t) => call("languages", { task: t })));
  const all = [...new Set([...(g.r ?? []), ...(m.r ?? []), ...(p.r ?? [])])];
  $("lang").innerHTML = all.map((l) => [l, langName(l)]).sort((a, b) => a[1].localeCompare(b[1]))
    .map(([l, n]) => `<option value="${l}">${esc(n)}</option>`).join("");
  $("lang").value = "yor_Latn";
  status("Ready. Type in the editor: the first suggestion downloads a model (about 20 MB).");
  refreshIgnored();
}
async function refreshIgnored() { const r = await call("ignored", { lang: lang() }); showIgnored(r.ok ? r.r : []); }
function showIgnored(words) {
  $("ignored").innerHTML = words.length ? `Ignored: ${words.map((w) => `<button class="chip" data-w="${esc(w)}" title="Stop ignoring">${esc(w)} ×</button>`).join(" ")}` : "";
}
$("ignored").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-w]"); if (!b) return;
  const r = await call("unignore", { word: b.dataset.w, lang: lang() });
  showIgnored(r.ok ? r.r : []); recheck();
});

// re-run suggestions and autocorrect with the new settings (an invisible edit: insert and remove a space at the end)
function recheck() {
  const sel = editor.state.selection;
  const at = sel.$from.end();                    // the end of the current paragraph
  editor.chain().insertContentAt(at, " ").run();  // two separate edits: the plugin sees a change, the text ends unchanged
  editor.chain().deleteRange({ from: at, to: at + 1 }).setTextSelection(sel.from).run();
}
$("lang").addEventListener("change", () => { closeMenu(); refreshIgnored(); recheck(); });
["on-suggest", "fallback", "on-mend", "eager"].forEach((id) => $(id).addEventListener("change", recheck));
document.querySelectorAll('input[name="kind"]').forEach((x) => x.addEventListener("change", recheck));

let exampleAt = 0;
$("example").onclick = () => {
  const keys = Object.keys(EXAMPLES);
  exampleAt = (exampleAt + 1) % keys.length;
  const l = keys[exampleAt];
  if (![...$("lang").options].some((o) => o.value === l)) return;
  $("lang").value = l; refreshIgnored(); closeMenu(); $("inspector").hidden = true;
  editor.commands.setContent(`<p>${esc(EXAMPLES[l])}</p>`, true);
  editor.commands.focus("end");
};

function count() {
  const t = editor.getText().trim();
  $("count").textContent = `${t ? t.split(/\s+/).length : 0} words`;
}
count();
loadLangs();
