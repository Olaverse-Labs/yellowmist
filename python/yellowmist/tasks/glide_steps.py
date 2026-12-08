"""Glide 1.1 (Dew) step models: one token per call, with the state kept per token prefix. Needs only numpy and
an onnxruntime session; the YellowMIST-Bench harness uses this same file."""
from __future__ import annotations

from collections import OrderedDict

import numpy as np


class Steps:
    """A step model (Glide 1.1, Dew): reads one token per call and carries its state (DeltaNet memories, convolution
    buffers, attention keys and values). States are kept per token prefix, so the decoder's search, which extends
    the same prefixes one token at a time, costs one step per new token. The typed text's own state is kept apart
    (context()), so the search's many short-lived prefixes never push it out: the next keystroke starts from it."""

    def __init__(self, sess, keep: int = 128, keep_context: int = 4):
        self.sess, self.keep, self.keep_context = sess, keep, keep_context
        ins = sess.get_inputs()[2:]                 # after input_ids, position
        self.names = [i.name for i in ins]
        # the start state is all zeros; the attention axes (named p<i>) start empty
        self.start = [np.zeros([1 if d == "batch" else (0 if isinstance(d, str) else d) for d in i.shape], np.float32)
                      for i in ins]
        self.cache: OrderedDict = OrderedDict()     # search prefixes, least recently used first
        self.ctx: OrderedDict = OrderedDict()       # typed-text prefixes (context())

    def _base(self, key: tuple):
        """The longest known prefix of key: (length, state)."""
        best, state = 0, self.start
        for k, v in self.ctx.items():               # typed text: a few entries
            if best < len(k) <= len(key) and key[:len(k)] == k:
                best, state = len(k), v[0]
        for n in range(len(key) - 1, best, -1):     # the search's prefixes extend the typed text by a few tokens
            v = self.cache.get(key[:n])
            if v is not None:
                return n, v[0]
        return best, state

    def logits(self, ids: list[int]) -> np.ndarray:
        key = tuple(ids)
        hit = self.cache.get(key) or self.ctx.get(key)
        if hit is not None:
            if key in self.cache:
                self.cache.move_to_end(key)
            return hit[1]
        n, state = self._base(key)
        for t in range(n, len(ids)):
            out = self.sess.run(None, {"input_ids": np.array([ids[t]], np.int64), "position": np.array([t], np.int64),
                                       **dict(zip(self.names, state))})
            lg, state = out[0][0], out[1:]
            self.cache[key[:t + 1]] = (state, lg)
        while len(self.cache) > self.keep:
            self.cache.popitem(last=False)
        return lg

    def context(self, ids: list[int]) -> None:
        """Read the typed text (language tag + text before the word being finished) and keep its state."""
        key = tuple(ids)
        if key not in self.ctx:
            self.logits(ids)
            self.ctx[key] = self.cache[key]
            while len(self.ctx) > self.keep_context:
                self.ctx.popitem(last=False)
        else:
            self.ctx.move_to_end(key)
