"""Quick end-to-end check of yellowmist.train (the notebook's path, few steps) on a GPU box:
load an encoder, continue pretraining, fine-tune Switch, save + export, register, and call ym.switch.
python tools/check_train.py   ->   TRAIN_CHECK_DONE {json}"""
import json
import time
import unicodedata

from huggingface_hub import hf_hub_download

import yellowmist as ym
from yellowmist import train as T

SRC = "olumideola/yellowmist-corpus"


def texts(lab, n=400):
    f = hf_hub_download(SRC, f"base/latn-africa-west-char2/eval/{lab}.jsonl", repo_type="dataset")
    out = []
    for line in open(f, encoding="utf-8"):
        out += [p for p in unicodedata.normalize("NFC", json.loads(line)["text"]).split("\n") if len(p) > 60]
        if len(out) >= n:
            break
    return out[:n]


t0 = time.time()
data = {"yor_Latn": texts("yor_Latn"), "eng_Latn": texts("eng_Latn")}
enc = T.Encoder.load("WA")
hist = T.continue_pretraining(enc, data, steps=60, batch=16, log_every=20)
sw = T.finetune_switch(enc, data, steps=150, batch=16)
out = sw.save("/tmp/my-switch")
ym.register("switch", str(out))
words = ym.switch("Mo fẹ́ go to the market", langs=["yor_Latn", "eng_Latn"])
meta = json.load(open(out / "onnx.json"))
pu = T.finetune_punct(enc, {"yor_Latn": data["yor_Latn"]}, steps=100, batch=16)
pout = pu.save("/tmp/my-punct")
ym.register("punct", str(pout))
p = ym.punct("e kaaro bawo ni", "yor_Latn")
print("TRAIN_CHECK_DONE", json.dumps({"pretrain_loss": [round(x, 3) for x in hist], "switch": [(w.text, w.lang) for w in words],
                                      "onnx": meta.get("parity"), "punct": p, "seconds": round(time.time() - t0)}, ensure_ascii=False), flush=True)
