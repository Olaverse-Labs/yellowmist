import { useRef, useState, type ReactNode } from "react";
import type { Fix } from "yellowmist";
import { useAutocorrectModel, useFixes } from "./hooks";
import { yellowmist } from "./yellowmist";

const LANGS: [string, string][] = [
  ["eng_Latn", "English"],
  ["yor_Latn", "Yoruba"],
  ["hau_Latn", "Hausa"],
  ["swh_Latn", "Swahili"],
  ["fra_Latn", "French"],
  ["deu_Latn", "German"],
];

/** Fixes that still match the text (the text may have changed since the check). */
const current = (text: string, fixes: Fix[]) => fixes.filter((f) => text.slice(f.start, f.end) === f.before);

/** The text again, with each fix wrapped in a <mark>: drawn behind the textarea to underline the words. */
function Underlines({ text, fixes }: { text: string; fixes: Fix[] }) {
  const parts: ReactNode[] = [];
  let pos = 0;
  for (const f of fixes) {
    parts.push(text.slice(pos, f.start));
    parts.push(<mark key={f.start} className={`ym-${f.kind}`}>{f.before}</mark>);
    pos = f.end;
  }
  parts.push(text.slice(pos) + "\n"); // a last line break keeps the two layers the same height
  return <>{parts}</>;
}

export default function App() {
  const [lang, setLang] = useState("eng_Latn");
  const [text, setText] = useState("");
  const [again, setAgain] = useState(0);
  const model = useAutocorrectModel(lang);
  const { fixes, error } = useFixes(text, lang, model.state === "ready", again);
  const shown = current(text, fixes);
  const textRef = useRef(text);
  textRef.current = text;
  const backdrop = useRef<HTMLDivElement>(null);

  async function applyFixes(fs: Fix[]) {
    const before = text;
    const after = await yellowmist().apply(before, fs);
    if (textRef.current === before) setText(after); // typed meanwhile: keep what was typed
  }

  async function ignoreWord(f: Fix) {
    await yellowmist().ignore(f.before, lang); // kept as typed from now on (in the worker)
    setAgain((n) => n + 1);
  }

  const status = model.state === "error" ? `Could not load the model: ${model.message}`
    : model.state === "loading" ? "Loading the autocorrect model (the first time downloads 12-40 MB)..."
    : error ? `Check failed: ${error}`
    : "Ready.";

  return (
    <main>
      <h1>Autocorrect</h1>
      <label>
        Language{" "}
        <select value={lang} onChange={(e) => setLang(e.target.value)}>
          {LANGS.map(([code, name]) => <option key={code} value={code}>{name} ({code})</option>)}
        </select>
      </label>

      <div className="editor">
        <div className="backdrop" ref={backdrop} aria-hidden="true">
          <Underlines text={text} fixes={shown} />
        </div>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onScroll={(e) => { if (backdrop.current) backdrop.current.scrollTop = e.currentTarget.scrollTop; }}
          placeholder="Type here, e.g. I recieve teh letter yesterday"
          spellCheck={false}
          rows={6}
        />
      </div>

      <p className="status" data-status={model.state}>{status}</p>

      <h2>Fixes ({shown.length})</h2>
      <button data-testid="fix-all" disabled={!shown.length} onClick={() => applyFixes(shown)}>Fix all</button>
      <ul>
        {shown.map((f) => (
          <li key={`${f.start}:${f.before}`} className="fix">
            <s>{f.before}</s> → <b>{f.after}</b> <small>{f.kind}</small>{" "}
            <button onClick={() => applyFixes([f])}>Apply</button>{" "}
            <button onClick={() => ignoreWord(f)}>Ignore</button>
          </li>
        ))}
      </ul>
    </main>
  );
}
