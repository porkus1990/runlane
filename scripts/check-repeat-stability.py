#!/usr/bin/env python3
"""Compare three independent capture directories pixel-for-pixel, retaining inputs.
Usage: python3 scripts/check-repeat-stability.py RUN1 RUN2 RUN3
The runs must be from the same mode and environment and contain all 134 states.
"""
import json
import sys
from pathlib import Path
from PIL import Image, ImageChops


def main(paths):
    if len(paths) != 3 or len({str(p.resolve()) for p in paths}) != 3:
        raise ValueError('Provide three distinct capture directories')
    envs = [json.loads((p / 'states-environment.json').read_text()) for p in paths]
    for key in ('mode', 'browser', 'args', 'deviceScaleFactor', 'locale', 'timezone', 'clock', 'appBuild', 'reference'):
        if any(e.get(key) is None for e in envs) or len({json.dumps(e[key], sort_keys=True) for e in envs}) != 1:
            raise ValueError(f'Inconsistent or missing environment: {key}')
    reports = [json.loads((p / 'states-measurements.json').read_text()) for p in paths]
    maps = [{f"{r['name']}-{r['width']}": r for r in report['compared']} for report in reports]
    if any(r.get('remaining') != 0 or r.get('errors') or r.get('open') or len(r['compared']) != 134 for r in reports) or any(len(m) != 134 for m in maps) or any(set(m) != set(maps[0]) for m in maps[1:]):
        raise ValueError('Each run must contain the same 134 unique compared states')
    results = []
    for key in sorted(maps[0]):
        images = [Image.open(p / f'real-{key}.png').convert('RGBA') for p in paths]
        if len({im.size for im in images}) != 1:
            results.append({'key': key, 'status': 'unstable', 'reason': 'dimensions differ'})
            continue
        differences = []
        for im in images[1:]:
            channels = ImageChops.difference(images[0], im).split()
            mask = channels[0]
            for channel in channels[1:]:
                mask = ImageChops.lighter(mask, channel)
            differences.append(sum(mask.histogram()[1:]))
        results.append({'key': key, 'status': 'stable' if not any(differences) else 'unstable', 'differentPixels': differences})
    print(json.dumps({'mode': envs[0]['mode'], 'runs': [str(p) for p in paths], 'cases': results}, indent=2))
    return int(any(r['status'] != 'stable' for r in results))


if __name__ == '__main__':
    try:
        sys.exit(main([Path(p) for p in sys.argv[1:]]))
    except (ValueError, KeyError, OSError) as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(2)
