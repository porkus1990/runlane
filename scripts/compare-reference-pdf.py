"""Compare the embedded mockup images with both captures (Python 3, PyMuPDF and Pillow)."""
import io
import json
import sys
from pathlib import Path

import fitz
from PIL import Image, ImageChops

output = Path(sys.argv[1] if len(sys.argv) > 1 else 'test-results/comparison')
pages = ['home', 'fix', 'review', 'board', 'apps']
source = Path(__file__).resolve().parents[1] / 'docs/reference/Runlane-Mockups.pdf'


def count_differences(reference, path):
    with Image.open(path) as image:
        if image.size != reference.size:
            raise ValueError(f'{path} has size {image.size} instead of {reference.size}')
        diff = ImageChops.difference(reference, image.convert('RGB'))
        # Per-channel maxima retain even a difference of one in blue.
        red, green, blue = diff.split()
        largest = ImageChops.lighter(red, ImageChops.lighter(green, blue))
        return reference.width * reference.height - largest.histogram()[0]


results = []
with fitz.open(source) as document:
    if len(document) != len(pages):
        raise ValueError('Unexpected number of mockup pages')
    for index, name in enumerate(pages):
        images = document[index].get_images()
        if sorted(item[2] for item in images) != [585, 2160]:
            raise ValueError(f'Unexpected mockup images on page {index + 1}')
        for item in images:
            width = 390 if item[2] == 585 else 1440
            raw = document.extract_image(item[0])['image']
            with Image.open(io.BytesIO(raw)) as embedded:
                reference = embedded.convert('RGB')
            result = {'page': index + 1, 'view': name, 'width': width}
            for label, prefix in [('html', 'expected'), ('app', 'real')]:
                path = output / f'{prefix}{name}{width}.png'
                result[label] = count_differences(reference, path)
            results.append(result)
            print(result)
(output / 'pdf.json').write_text(json.dumps(results, indent=2) + '\n', encoding='utf8')
if any(row['html'] or row['app'] for row in results):
    sys.exit('PDF mismatch')
