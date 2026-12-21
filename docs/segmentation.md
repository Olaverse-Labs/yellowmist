# Word boundaries

Thai, Lao, Khmer and Burmese are written without spaces between words. Search, spell-checking, next-word prediction
and text-to-speech all need words first. One model handles all four scripts.

```python
ym.segment("ภาษาไทยไม่มีช่องว่างระหว่างคำ", "tha_Thai")
# ['ภาษาไทย', 'ไม่', 'มี', 'ช่องว่าง', 'ระหว่าง', 'คำ']
ym.segment("ຂ້ອຍຮັກພາສາລາວ", "lao_Laoo")
```

```js
const words = await ym.segment("ภาษาไทยไม่มีช่องว่างระหว่างคำ", "tha_Thai");
```

```rust
let words = yellowmist::segment("ภาษาไทยไม่มีช่องว่างระหว่างคำ", "tha_Thai")?;   // Vec<String>
```

```bash
yellowmist segment "ภาษาไทยไม่มีช่องว่างระหว่างคำ" --lang tha_Thai
```

Labels: `tha_Thai`, `lao_Laoo`, `khm_Khmr`, `mya_Mymr`.

What happens around the model:

- **Spaces.** Thai keeps every space as a word break. For Lao, Khmer and Burmese, a space between two letters of
  the script is removed first, as in training; a space next to anything else (Latin text, digits, punctuation)
  stays a break.
- **Other scripts.** A run of letters or digits in another script stays one word and always breaks from the text
  around it, so names and numbers come through whole:

    ```python
    ym.segment("ระบบขนส่งฉุกเฉินใน Ürümqi เริ่มปี 1800", "tha_Thai")
    # ['ระบบ', 'ขนส่ง', 'ฉุกเฉิน', 'ใน', 'Ürümqi', 'เริ่ม', 'ปี', '1800']
    ym.segment("ខ្ញុំទៅ Phnom Penh ថ្ងៃនេះ", "khm_Khmr")
    # ['ខ្ញុំ', 'ទៅ', 'Phnom', 'Penh', 'ថ្ងៃ', 'នេះ']
    ```

    Latin letters and digits written together (`COVID19`, `800m`) stay one word.
- **Thai particles.** `หน่อย`, `ครับ`, `ค่ะ`, `นะคะ` and `นะครับ` are split off the word before them
  (`ขอข้อมูลเกี่ยวกับสมองหน่อย` → `… สมอง | หน่อย`). Shorter particles such as `นะ` and `คะ` are left to the model,
  because they also end ordinary words (`ชนะ`, "to win").

!!! tip "Search"
    For a keyword index, segment the stored text and the query with the same call. Short queries (one or two words)
    are the hardest case for any segmenter; a model that uses context can split a word on its own differently from
    the same word in a sentence.

## How good is it

Word F1 on public hand-segmented test sets, against the usual open tool for each language:

| Language | Test set | YellowMIST | Open tool |
|---|---|---|---|
| Thai | BEST 2010 | 69.0% | 69.3% (PyThaiNLP) |
| Burmese | myPOS 3.0 | 84.4% | 83.1% (pyidaungsu) |
| Lao | HVULao Datatest1k | 74.6% | 75.1% (LaoNLP) |
| Khmer | ALT test | 98.1% | |
| Khmer | khPOS | 67.5% | 92.5% (khmer-nltk) |

!!! note "Khmer follows ALT's word boundaries"
    Khmer and Burmese were trained on the hand-segmented Asian Language Treebank (CC BY 4.0), which splits Khmer
    words more finely than khPOS. That is a difference in convention, not an error: a model trained on khPOS-style
    labels shows the mirror image. Pick the convention your application expects.
