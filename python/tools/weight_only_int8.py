"""CLI: python weight_only_int8.py model.onnx model.int8.onnx (see yellowmist.train.woq)."""
import sys

from yellowmist.train.woq import convert

print(convert(sys.argv[1], sys.argv[2]), "weights to int8 ->", sys.argv[2])
