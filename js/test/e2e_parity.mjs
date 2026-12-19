// End-to-end JS run of the parity cases (rust/scripts/parity.py writes them): one JSON line per case on stdout.
// Usage: node test/e2e_parity.mjs < cases.jsonl     (needs onnxruntime-node and HF_TOKEN for private models)
import { createInterface } from "node:readline";
import * as ort from "onnxruntime-node";
import * as ym from "../dist/index.js";

ym.configure({ ort, hfToken: process.env.HF_TOKEN });
const cp2u = (t, n) => Array.from(t).slice(0, n).join("").length;          // code points -> JS string index
const u2cp = (t, i) => Array.from(t.slice(0, i)).length;
const fixes = (t, fs) => fs.map(f => [u2cp(t, f.start), u2cp(t, f.end), f.before, f.after, f.kind]);
const r4 = x => Math.round(x * 1e4) / 1e4;

for await (const line of createInterface({ input: process.stdin })) {
  const c = JSON.parse(line);
  let out;
  try {
    const p = c.precision && c.precision !== "auto" ? c.precision : undefined;
    if (c.ignore) ym.ignore(c.ignore, c.lang);
    switch (c.task) {
      case "translate": out = { ok: await ym.translate(c.text, { from: c.from, to: c.to, size: c.size ?? "auto", pivot: c.pivot ?? true, allowOptIn: c.allow_opt_in ?? false, precision: p }) }; break;
      case "memory": {
        await ym.unload();
        ym.setMemoryLimit(c.limit);
        try {
          for (const [a, b] of c.pairs) await ym.translate("The weather is fine today.", { from: a, to: b, allowOptIn: true });
          if (c.mend) await ym.mend("Mo fe lo si oja", c.mend);
          if (c.punct) await ym.punct("bawo ni o se wa", c.punct);
          const seen = ym.loaded().map(m => [m.task, m.model, m.mb]);
          const n = c.unload_task || c.unload_lang ? await ym.unload({ task: c.unload_task ?? undefined, lang: c.unload_lang ?? undefined }) : -1;
          out = { ok: [seen, n, ym.loaded().map(m => [m.task, m.model])] };
        } finally { ym.setMemoryLimit(512); await ym.unload(); }
        break;
      }
      case "busy": {
        await ym.unload();
        ym.setMemoryLimit(1);
        try { out = { ok: await Promise.all(c.pairs.map(([a, b]) => ym.translate(c.text, { from: a, to: b }))) }; }
        finally { ym.setMemoryLimit(512); await ym.unload(); }
        break;
      }
      case "punct": out = { ok: await ym.punct(c.text, c.lang, { precision: p }) }; break;
      case "segment": out = { ok: await ym.segment(c.text, c.lang, { precision: p }) }; break;
      case "switch": out = { ok: (await ym.switch(c.text, { langs: c.langs ?? undefined, precision: p })).map(w => [w.text, w.lang, r4(w.score)]) }; break;
      case "suggest": { const s = await ym.suggest(c.text, c.lang, { precision: p }); out = { ok: [s.text, s.source, r4(s.score)] }; break; }
      case "mend": { const r = await ym.mend(c.text, c.lang, { precision: p, restore: c.restore ?? true, eagerness: c.eagerness ?? undefined, kinds: c.kinds ?? undefined }); out = { ok: [r.text, r.suggestion, r.mode] }; break; }
      case "flag": out = { ok: await ym.flag(c.text, c.lang, { precision: p }) }; break;
      case "check": {
        const range = c.range ? [cp2u(c.text, c.range[0]), cp2u(c.text, c.range[1])] : undefined;
        out = { ok: fixes(c.text, await ym.check(c.text, c.lang, { precision: p, kinds: c.kinds ?? undefined, range })) }; break;
      }
      case "apply_check": out = { ok: ym.apply(c.text, await ym.check(c.text, c.lang, { precision: p })) }; break;
      default: out = { error: `unknown task ${c.task}` };
    }
  } catch (e) { out = { error: String(e?.message ?? e) }; }
  if (c.ignore) ym.unignore(c.ignore, c.lang);
  console.log(JSON.stringify({ case: c, out }));
}
