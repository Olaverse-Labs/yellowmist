"""Rust crate vs the Python package on the same cases: identical text out, scores within 1e-3.
Run from the crate folder, with the Python package importable (PYTHONPATH=../python):
  python scripts/parity.py            # builds the example, runs both, prints mismatches and a summary"""
import json, subprocess, sys, time
sys.path.insert(0, "../python")
import yellowmist as ym

CASES = []
for lang, t in [("eng_Latn", "how are you doing today i hope all is well"), ("hin_Deva", "आप कैसे हैं मैं ठीक हूं"),
                ("yor_Latn", "bawo ni o se wa mo nireti pe ara re ya"), ("ell_Grek", "τι κανεις σημερα ολα καλα"),
                ("amh_Ethi", "እንዴት ነህ ዛሬ ሁሉም ደህና ነው"), ("arb_Arab", "كيف حالك اليوم اتمنى ان تكون بخير")]:
    CASES.append({"task": "punct", "text": t, "lang": lang})
for lang, t in [("tha_Thai", "สวัสดีครับวันนี้อากาศดีมาก"), ("lao_Laoo", "ສະບາຍດີທຸກຄົນ"), ("khm_Khmr", "សួស្តីអ្នកទាំងអស់គ្នា"),
                ("mya_Mymr", "မင်္ဂလာပါခင်ဗျာ")]:
    CASES.append({"task": "segment", "text": t, "lang": lang})

# segment rules (12-21): other-script runs stay whole, script/other always part, Thai particles split off, and
# Lao/Khmer/Burmese keep a space next to another script
for lang, t in [("tha_Thai", "ระบบขนส่งฉุกเฉินใน Ürümqi เริ่มปี 1800"), ("tha_Thai", "ขอข้อมูลเกี่ยวกับสมองหน่อย"),
                ("tha_Thai", "ขอบคุณมากครับ ไปก่อนนะคะ"), ("tha_Thai", "ราคา100บาทCOVID-19"),
                ("khm_Khmr", "ខ្ញុំទៅ Phnom Penh ថ្ងៃនេះ"), ("lao_Laoo", "ຂ້ອຍໄປ Vientiane 2025"),
                ("mya_Mymr", "ကျွန်တော် Yangon ကိုသွားမယ်")]:
    CASES.append({"task": "segment", "text": t, "lang": lang})
for t, langs in [("I dey come, abeg wait small", ["pcm_Latn", "eng_Latn"]), ("main kal office jaunga but meeting is at 5", ["hin_Latn", "eng_Latn"]),
                 ("Привет, как дела сегодня", None), ("مرحبا كيف حالك", None), ("Ẹ kú àárọ̀, how was your night", ["yor_Latn", "eng_Latn"])]:
    CASES.append({"task": "switch", "text": t, "langs": langs})
for lang, t in [("eng_Latn", "I will see you at the"), ("eng_Latn", "Thank you very much for your"), ("eng_Latn", "I will see you tomor"),
                ("yor_Latn", "Ẹ kú"), ("rus_Cyrl", "Добрый"), ("hin_Deva", "आप कैसे"), ("swe_Latn", "Jag vill gärna"),
                ("hau_Latn", "Ina kwana, yaya"), ("lin_Latn", "Mbote na"), ("tha_Thai", "สวัสดี"), ("pes_Arab", "سلام، حال شما")]:
    for p in ("auto", "fp32"):
        CASES.append({"task": "suggest", "text": t, "lang": lang, "precision": p})

for lang, t in [("yor_Latn", "Bawo ni o se wa? Mo fe lo si oja lola"), ("yor_Latn", "Ẹ kú àárọ̀, ṣé dáadáa ni"),
                ("ibo_Latn", "Kedu ka i mere? Anyi ga aga ahia echi"), ("hau_Latn", "Ina kwana, yaya aiki da gida"),
                ("fra_Latn", "Je suis alle au marche hier soir avec mes amis"), ("eng_Latn", "I recieve teh letter yesterday and it was grate"),
                ("vie_Latn", "Toi di hoc o truong moi ngay"), ("deu_Latn", "Ich habe das Buch gelesen und es war sehr gut"),
                ("swh_Latn", "Habari yako rafiki, umeamkaje leo"), ("ell_Grek", "Καλημερα, τι κανεις σημερα"),
                ("arb_Arab", "مرحبا كيف حالك اليوم"), ("rus_Cyrl", "Привет, как дела у тебя сегодня")]:
    CASES.append({"task": "mend", "text": t, "lang": lang})
    CASES.append({"task": "flag", "text": t, "lang": lang})
for lang, t in [("eng_Latn", "I will send the reprot on Firday and doign it now"), ("rus_Cyrl", "Я прочитал эту книгу вчера вечеорм"),
                ("fra_Latn", "Je vais envoyer le rapprot vendredi")]:   # word-list gate cases
    CASES.append({"task": "mend", "text": t, "lang": lang})
    CASES.append({"task": "flag", "text": t, "lang": lang})
for lang, t in [("kab_Latn", "Azul, amek telliḍ ass-a? Ad ruḥeɣ ar ssuq azekka"), ("xho_Latn", "Molo mhlobo, unjani namhlanje"),
                ("som_Latn", "Iska warran saaxiib, sidee tahay maanta"), ("ukr_Cyrl", "Привіт, як справи у тебе сьогодні вечеорм"),
                ("hye_Armn", "Բարեւ, ինչպես ես այսօր"), ("arz_Arab", "ازيك يا صاحبي عامل ايه النهاردة"),
                ("hau_Latn", "Ina kwana, yaya aiki da gida? Zan tafi kasuwa gobe"),
                ("deu_Latn", "Ich habe heute leider keine Ziet für das Treffen"), ("spa_Latn", "Mañana vamos a la playa con mis amgos"),
                ("por_Latn", "Obrigado pela ajuda, até amanhã"), ("cat_Latn", "Bon dia, com estàs avui?")]:   # Mend 1.1 languages (tm + lx inputs)
    CASES.append({"task": "mend", "text": t, "lang": lang})
    CASES.append({"task": "flag", "text": t, "lang": lang})
    CASES.append({"task": "check", "text": t, "lang": lang})
CASES.append({"task": "mend", "text": "Bawo ni o se wa? Mo fe lo si oja lola", "lang": "yor_Latn", "restore": False})
CASES.append({"task": "mend", "text": "Bawo ni o se wa? Mo fe lo si oja lola", "lang": "yor_Latn", "eagerness": 0.9})
CASES.append({"task": "mend", "text": "Bawo ni o se wa? Mo fe lo si oja lola", "lang": "yor_Latn", "precision": "fp32"})

T_YO, T_EN = "Bawo ni o se wa? Mo fe lo si oja lola", "I recieve teh letter yesterday and it was grate"
for lang, t in [("yor_Latn", T_YO), ("eng_Latn", T_EN), ("fra_Latn", "Je suis alle au marche hier soir avec mes amis"),
                ("ibo_Latn", "Kedu ka i mere? Anyi ga aga ahia echi"), ("vie_Latn", "Toi di hoc o truong moi ngay")]:
    CASES.append({"task": "check", "text": t, "lang": lang})
    CASES.append({"task": "apply_check", "text": t, "lang": lang})
for kinds in (["accents"], ["spelling", "context"], ["spelling"], ["context"]):
    CASES.append({"task": "check", "text": T_YO, "lang": "yor_Latn", "kinds": kinds})
    CASES.append({"task": "check", "text": T_EN, "lang": "eng_Latn", "kinds": kinds})
    CASES.append({"task": "mend", "text": T_YO, "lang": "yor_Latn", "kinds": kinds})
CASES.append({"task": "check", "text": T_YO, "lang": "yor_Latn", "range": [17, 23]})       # "fe lo" region
CASES.append({"task": "check", "text": T_EN, "lang": "eng_Latn", "range": [2, 9]})         # "recieve"
CASES.append({"task": "check", "text": T_EN, "lang": "eng_Latn", "range": [10, 10]})       # a cursor inside "teh"
CASES.append({"task": "check", "text": T_YO, "lang": "yor_Latn", "ignore": ["oja", "lola"]})
CASES.append({"task": "mend", "text": T_YO, "lang": "yor_Latn", "ignore": ["oja"]})
CASES.append({"task": "flag", "text": T_EN, "lang": "eng_Latn", "ignore": ["teh"]})
CASES.append({"task": "check", "text": "Ẹ kú àárọ̀ , se dada ni", "lang": "yor_Latn"})

# translation: tagged models, the tokenizer fixes (Q/Z looked up in the vocabulary; pieces Marian maps to <unk>), mini,
# the route through English, opt-in errors (JW300 + low chrF: twi; unscored: wln), 12-19 group models (tam, amh)
TT = "In late 2017, ZMapp appeared on QVC. The trial was a success, and the team was happy."
for a, b, kw in [("eng_Latn", "fra_Latn", {}), ("eng_Latn", "fra_Latn", {"size": "mini"}),
                 ("eng_Latn", "zho_Hans", {"allow_opt_in": True}), ("eng_Latn", "zho_Hans", {}),
                 ("eng_Latn", "srp_Cyrl", {}), ("eng_Latn", "hrv_Latn", {}), ("eng_Latn", "tur_Latn", {}),
                 ("eng_Latn", "kaz_Cyrl", {"allow_opt_in": True}), ("eng_Latn", "ind_Latn", {}),
                 ("deu_Latn", "zsm_Latn", {}), ("eng_Latn", "luo_Latn", {"allow_opt_in": True}),
                 ("eng_Latn", "arb_Arab", {}), ("ron_Latn", "ukr_Cyrl", {}), ("fra_Latn", "swh_Latn", {}),
                 ("fra_Latn", "swh_Latn", {"pivot": False}), ("eng_Latn", "hau_Latn", {}),
                 ("eng_Latn", "twi_Latn", {}), ("wln_Latn", "eng_Latn", {}), ("eng_Latn", "tam_Taml", {}),
                 ("amh_Ethi", "eng_Latn", {})]:
    CASES.append({"task": "translate", "text": TT, "from": a, "to": b, **kw})
CASES.append({"task": "translate", "text": "how are you today i hope you are well and the family too", "from": "eng_Latn", "to": "deu_Latn"})
# memory: a small limit over many models (loaded() must agree: same models, same order, same MB), then unload by task
# and by language; "busy": calls at once with a 1 MB limit (a model in use must never be freed mid-call)
PAIRS = [["eng_Latn", "fra_Latn"], ["eng_Latn", "deu_Latn"], ["eng_Latn", "spa_Latn"], ["fra_Latn", "eng_Latn"],
         ["eng_Latn", "hrv_Latn"], ["eng_Latn", "ind_Latn"], ["eng_Latn", "fra_Latn"]]
CASES.append({"task": "memory", "limit": 400, "pairs": PAIRS, "unload_task": "translate"})
CASES.append({"task": "memory", "limit": 0, "pairs": PAIRS[:3], "mend": "yor_Latn", "punct": "yor_Latn", "unload_lang": "eng_Latn"})
CASES.append({"task": "memory", "limit": 150, "pairs": PAIRS[:2], "mend": "eng_Latn", "punct": "eng_Latn"})
CASES.append({"task": "busy", "text": TT * 3, "pairs": PAIRS[:4]})


def _memory(c):
    ym.unload()
    ym.set_memory_limit(c["limit"])
    try:
        for a, b in c["pairs"]:
            ym.translate("The weather is fine today.", a, b, allow_opt_in=True)
        if c.get("mend"):
            ym.mend("Mo fe lo si oja", c["mend"])
        if c.get("punct"):
            ym.punct("bawo ni o se wa", c["punct"])
        seen = [[m["task"], m["model"], m["mb"]] for m in ym.loaded()]
        n = ym.unload(task=c.get("unload_task"), lang=c.get("unload_lang")) if (c.get("unload_task") or c.get("unload_lang")) else -1
        left = [[m["task"], m["model"]] for m in ym.loaded()]
        return {"ok": [seen, n, left]}
    finally:
        ym.set_memory_limit(512)
        ym.unload()


def _busy(c):
    from concurrent.futures import ThreadPoolExecutor
    ym.unload()
    ym.set_memory_limit(1)
    try:
        with ThreadPoolExecutor(len(c["pairs"])) as ex:
            return {"ok": list(ex.map(lambda p: ym.translate(c["text"], p[0], p[1]), c["pairs"]))}
    finally:
        ym.set_memory_limit(512)
        ym.unload()


def py(c):
    if c.get("ignore"):
        ym.ignore(*c["ignore"], lang=c["lang"])
    try:
        return _py(c)
    finally:
        if c.get("ignore"):
            ym.unignore(*c["ignore"], lang=c["lang"])


def _py(c):
    try:
        if c["task"] == "translate":
            return {"ok": ym.translate(c["text"], c["from"], c["to"], size=c.get("size", "auto"), pivot=c.get("pivot", True),
                                       allow_opt_in=c.get("allow_opt_in", False), precision=c.get("precision", "auto"))}
        if c["task"] == "memory":
            return _memory(c)
        if c["task"] == "busy":
            return _busy(c)
        if c["task"] == "punct":
            return {"ok": ym.punct(c["text"], c["lang"])}
        if c["task"] == "segment":
            return {"ok": ym.segment(c["text"], c["lang"])}
        if c["task"] == "switch":
            return {"ok": [[w.text, w.lang, round(w.score, 4)] for w in ym.switch(c["text"], langs=c["langs"])]}
        if c["task"] == "mend":
            r = ym.mend(c["text"], c["lang"], restore=c.get("restore", True), eagerness=c.get("eagerness"),
                        precision=c.get("precision", "auto"), kinds=c.get("kinds"))
            return {"ok": [r.text, r.suggestion, r.mode]}
        if c["task"] == "check":
            fs = ym.check(c["text"], c["lang"], kinds=c.get("kinds"), range=tuple(c["range"]) if c.get("range") else None,
                          precision=c.get("precision", "auto"))
            return {"ok": [[f.start, f.end, f.before, f.after, f.kind] for f in fs]}
        if c["task"] == "apply_check":
            return {"ok": ym.apply(c["text"], ym.check(c["text"], c["lang"], precision=c.get("precision", "auto")))}
        if c["task"] == "flag":
            return {"ok": [[w, b] for w, b in ym.flag(c["text"], c["lang"], precision=c.get("precision", "auto"))]}
        s = ym.suggest(c["text"], c["lang"], precision=c.get("precision", "auto"))
        return {"ok": [s.text, s.source, round(s.score, 4)]}
    except Exception as e:
        return {"error": str(e)}


def same(a, b):
    if isinstance(a, float) and isinstance(b, float):
        return abs(a - b) <= 1e-3
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(same(x, y) for x, y in zip(a, b))
    return a == b


subprocess.run(["cargo", "build", "--release", "--example", "parity"], check=True)
t0 = time.time()
rs = subprocess.run(["target/release/examples/parity"], input="\n".join(json.dumps(c) for c in CASES), capture_output=True, text=True)
print(rs.stderr[-2000:]) if rs.returncode else None
rust = [json.loads(l)["out"] for l in rs.stdout.splitlines()]
print(f"rust: {len(rust)} cases in {time.time() - t0:.0f}s", flush=True)
js = None
import os, shutil
if shutil.which("node") and os.path.exists("../js/dist/index.js"):
    t0 = time.time()
    jr = subprocess.run(["node", "test/e2e_parity.mjs"], cwd="../js", input="\n".join(json.dumps(c) for c in CASES), capture_output=True, text=True)
    print(jr.stderr[-2000:]) if jr.returncode else None
    js = [json.loads(l)["out"] for l in jr.stdout.splitlines()]
    print(f"js: {len(js)} cases in {time.time() - t0:.0f}s", flush=True)
def agree(p, r):
    return ("error" in p and "error" in r) or ("ok" in p and "ok" in r and same(p["ok"], r["ok"]))


bad = badjs = 0
for n, (c, r) in enumerate(zip(CASES, rust)):
    p = py(c)
    ok = agree(p, r)
    bad += not ok
    what = c.get("text", "")[:30] or str(c.get("limit"))
    line = f"{'OK  ' if ok else 'DIFF'} {c['task']} {c.get('lang', '')}{c.get('from', '')}>{c.get('to', '')} {c.get('kinds') or ''} {c.get('range') or ''} {what} | py: {json.dumps(p, ensure_ascii=False)[:180]} | rust: {json.dumps(r, ensure_ascii=False)[:180]}"
    if js is not None and n < len(js):
        okj = agree(p, js[n])
        badjs += not okj
        if not okj:
            line = line.replace("OK  ", "DIFF", 1) if ok else line
            line += f" | js: {json.dumps(js[n], ensure_ascii=False)[:180]}"
    print(line, flush=True)
print(f"PARITY: {len(CASES) - bad}/{len(CASES)} same" + ("" if len(rust) == len(CASES) else f" (rust gave {len(rust)} answers)"), flush=True)
if js is not None:
    print(f"PARITY JS: {len(CASES) - badjs}/{len(CASES)} same" + ("" if len(js) == len(CASES) else f" (js gave {len(js)} answers)"), flush=True)
