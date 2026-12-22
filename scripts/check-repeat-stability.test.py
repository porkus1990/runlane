import importlib.util
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from PIL import Image

spec = importlib.util.spec_from_file_location('repeat', Path(__file__).with_name('check-repeat-stability.py'))
repeat = importlib.util.module_from_spec(spec)
spec.loader.exec_module(repeat)


class RepeatTests(unittest.TestCase):
    def test_exact_pixel_and_missing_capture(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = [Path(tmp) / str(i) for i in range(3)]
            env = dict(mode='live', browser='1', args=[], deviceScaleFactor=1.5, locale='de-DE', timezone='Europe/Berlin', clock='fixed', appBuild='same', reference='same')
            cases = [dict(name=f'case{i}', width=390) for i in range(134)]
            for path in paths:
                path.mkdir()
                (path / 'states-environment.json').write_text(json.dumps(env))
                (path / 'states-measurements.json').write_text(json.dumps(dict(compared=cases, remaining=0, errors=[], open=[])))
                for case in cases:
                    Image.new('RGBA', (2, 2), 'white').save(path / f"real-{case['name']}-390.png")
            with redirect_stdout(StringIO()):
                self.assertEqual(repeat.main(paths), 0)
                image = Image.new('RGBA', (2, 2), 'white')
                image.putpixel((0, 0), (254, 255, 255, 255))
                image.save(paths[1] / 'real-case0-390.png')
                self.assertEqual(repeat.main(paths), 1)
                (paths[1] / 'real-case0-390.png').unlink()
                with self.assertRaises(OSError):
                    repeat.main(paths)


if __name__ == '__main__':
    unittest.main()
