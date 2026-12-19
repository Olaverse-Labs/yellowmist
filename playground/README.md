---
title: YellowMIST Playground
emoji: 🌼
colorFrom: yellow
colorTo: red
sdk: static
pinned: false
license: apache-2.0
short_description: On-device writing help and translation for 475 languages
---

# YellowMIST Playground

A writing editor with the YellowMIST models built in, for 475 languages: next-word suggestions as you type (Tab
accepts), autocorrect with tone marks and accents (click an underlined word to accept or ignore it), punctuation and
capitals, the language of every word, word breaks for Thai, Lao, Khmer and Burmese, and translation (Translate
replaces the selection or the current paragraph; Helsinki-NLP OPUS-MT models, downloaded once per language pair). The playground also offers opt-in pairs, marked
"opt-in": they score below chrF 35 on FLORES-200 or were trained partly on JW300, whose licence is unclear.

It is a TipTap editor with the [`yellowmist-tiptap`](https://www.npmjs.com/package/yellowmist-tiptap) plugin, the
same one you can add to your own editor. Everything runs on your device with the `yellowmist` JavaScript library and
ONNX Runtime Web: no server, and your text never leaves the page.
