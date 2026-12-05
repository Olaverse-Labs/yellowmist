"""Weight-only int8: store each large MatMul/Gather weight as int8 (per output channel, symmetric) with a
DequantizeLinear in front, so the maths stays fp32. Every ONNX Runtime build (CPU, web/wasm, mobile) then computes the
same numbers, unlike dynamic quantisation, whose integer kernels differ between builds.
Usage: python weight_only_int8.py model.onnx model.int8.onnx"""
import numpy as np
import onnx
from onnx import helper, numpy_helper


def convert(src: str, dst: str) -> int:
    m = onnx.load(src)
    g = m.graph
    inits = {i.name: i for i in g.initializer}
    uses = {}
    for n in g.node:
        for k, x in enumerate(n.input):
            uses.setdefault(x, []).append((n, k))
    new_inits, new_nodes, done = [], [], 0
    for name, init in list(inits.items()):
        w = numpy_helper.to_array(init)
        if w.dtype != np.float32 or w.ndim != 2 or w.size < 4096:
            continue
        us = uses.get(name, [])
        if not us or not all((n.op_type == "MatMul" and k == 1) or (n.op_type == "Gather" and k == 0) for n, k in us):
            continue
        axis = 1 if all(n.op_type == "MatMul" for n, _ in us) else 0      # MatMul B [in, out]: per out column; Gather: per row
        amax = np.abs(w).max(axis=1 - axis, keepdims=True)
        scale = np.where(amax > 0, amax / 127.0, 1.0).astype(np.float32)
        q = np.clip(np.round(w / scale), -127, 127).astype(np.int8)
        qn, sn, zn = name + "_wq", name + "_ws", name + "_wz"
        new_inits += [numpy_helper.from_array(q, qn), numpy_helper.from_array(scale.reshape(-1), sn),
                      numpy_helper.from_array(np.zeros(scale.size, np.int8), zn)]
        new_nodes.append(helper.make_node("DequantizeLinear", [qn, sn, zn], [name], axis=axis, name=name + "_dq"))
        g.initializer.remove(init)
        done += 1
    g.initializer.extend(new_inits)
    for n in reversed(new_nodes):
        g.node.insert(0, n)
    if m.opset_import[0].version < 13:
        m.opset_import[0].version = 13
    onnx.save(m, dst)
    return done
