#!/usr/bin/env python3
"""usage: decode_png.py <png> <expected payload>  ->  one JSON line {"zxing": bool, "opencv": bool}. Both read the whole screenshot."""
import json, sys
import cv2, numpy as np, zxingcpp
from PIL import Image

png, want = sys.argv[1], sys.argv[2]
img = Image.open(png).convert('RGB')
zx = any(r.text == want for r in zxingcpp.read_barcodes(img))
arr = cv2.cvtColor(np.array(img), cv2.COLOR_RGB2BGR)
det = cv2.QRCodeDetector()
text, _, _ = det.detectAndDecode(arr)
if text != want:
    big = cv2.resize(arr, None, fx=2, fy=2, interpolation=cv2.INTER_NEAREST)
    text, _, _ = det.detectAndDecode(big)
print(json.dumps({'zxing': zx, 'opencv': text == want}))
