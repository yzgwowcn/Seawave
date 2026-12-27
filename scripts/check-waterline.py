"""Verify the fixed detail view captured by verify-photo.mjs (Pillow + numpy)."""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

root = Path(sys.argv[1] if len(sys.argv) > 1 else 'releases/V4.4.2')


def rgb(name):
    with Image.open(root / (name + '.png')) as image:
        assert image.size == (1280, 720)
        return np.asarray(image.convert('RGB'), dtype=float)


old = rgb('baseline/detail')
current = rgb('screenshots/detail')
mask = rgb('screenshots/detail-contact')
luma = np.array([.21, .72, .07])
report = {}
# Fixed screen rectangles just below each visible front edge. Ignore shaded
# rock pixels by requiring a strong contact channel in the diagnostic pass.
for name, x, y, w, h in [('main', 460, 320, 340, 65), ('sub', 700, 580, 260, 76)]:
    rect = np.s_[y:y+h, x:x+w]
    contact = mask[rect][:,:,0] > 165
    assert contact.sum() > 350, name + ': missing contact band'
    previous = (old[rect][contact] @ luma).mean()
    new = (current[rect][contact] @ luma).mean()
    assert 8 < new < previous * .85, name + ': check shadow strength'
    report[name] = dict(samples=int(contact.sum()), before=round(previous, 1), after=round(new, 1))
# The top left of this view is entirely unobstructed water.
assert mask[:120,:220].max() == 0, 'unexpected open-water occlusion'
report['clearWater'] = True
print(json.dumps(report, indent=2))
(root/'contact.json').write_text(json.dumps(report, indent=2)+'\n',encoding='utf-8')

