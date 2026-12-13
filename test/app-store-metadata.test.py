"""App Store listing text in ios/fastlane/metadata must fit Apple's fields.

The submit lane's deliver call uploads these files, so a field over Apple's
limit, a keyword that repeats an indexed word, or another company's brand in
the keyword field would fail review or waste search space. Reads files only.
"""
from pathlib import Path
import re
import sys
import unicodedata
import unittest

ROOT = Path(__file__).resolve().parents[1]
METADATA = ROOT / 'ios/fastlane/metadata'

# App Store Connect limits, in characters.
LIMITS = {
    'name.txt': 30,
    'subtitle.txt': 30,
    'keywords.txt': 100,
    'promotional_text.txt': 170,
    'description.txt': 4000,
    'release_notes.txt': 4000,
}
# Words Apple already indexes or ignores: the category (Health & Fitness) and
# filler. Repeating them in the keyword field wastes characters.
INDEXED_ELSEWHERE = {'health', 'fitness', 'app', 'free', 'iphone', 'ipad'}
# Other companies' marks never go in the keyword field (App Review Guideline
# 2.3.7). Integrations may be named in the description instead.
TRADEMARKS = {
    'apple', 'garmin', 'whoop', 'zwift', 'strava', 'hyrox', 'intervals',
    'intervalsicu', 'claude', 'chatgpt', 'openai', 'anthropic', 'codex',
    'runna', 'hevy', 'strong', 'trainingpeaks', 'peloton', 'fitbod',
}


def fold(text):
    """Lowercase without accents, as App Store search matches."""
    decomposed = unicodedata.normalize('NFD', text.lower())
    return ''.join(c for c in decomposed if not unicodedata.combining(c))


def words(text):
    return set(re.findall(r'[a-z0-9]+', fold(text)))


def locales():
    return sorted(p for p in METADATA.iterdir() if p.is_dir()) if METADATA.is_dir() else []


class AppStoreMetadataTests(unittest.TestCase):
    def test_metadata_has_a_locale(self):
        self.assertTrue(locales(), 'ios/fastlane/metadata has no locale folder')

    def test_known_fields_fit_and_have_no_stray_whitespace(self):
        for locale in locales():
            for path in sorted(locale.glob('*.txt')):
                with self.subTest(path=str(path.relative_to(ROOT))):
                    self.assertIn(path.name, LIMITS, 'unknown listing field')
                    text = path.read_text(encoding='utf-8')
                    self.assertTrue(text.strip(), 'empty field')
                    self.assertEqual(text, text.strip(), 'leading or trailing whitespace')
                    self.assertEqual(text, unicodedata.normalize('NFC', text), 'text is not NFC')
                    if path.name in ('name.txt', 'subtitle.txt', 'keywords.txt'):
                        self.assertNotIn('\n', text, 'single-line field has a line break')
                    self.assertLessEqual(len(text), LIMITS[path.name],
                                         f'{len(text)} characters, limit {LIMITS[path.name]}')

    def test_keywords_spend_every_character_on_new_words(self):
        for locale in locales():
            path = locale / 'keywords.txt'
            if not path.exists():
                continue
            with self.subTest(locale=locale.name):
                text = path.read_text(encoding='utf-8')
                self.assertNotRegex(text, r'\s', 'spaces count against the 100 characters')
                terms = text.split(',')
                self.assertNotIn('', terms, 'empty keyword between commas')
                folded = [fold(term) for term in terms]
                self.assertEqual(len(folded), len(set(folded)), 'repeated keyword')
                indexed = set(INDEXED_ELSEWHERE)
                for field in ('name.txt', 'subtitle.txt'):
                    if (locale / field).exists():
                        indexed |= words((locale / field).read_text(encoding='utf-8'))
                for term in folded:
                    self.assertNotIn(term, indexed,
                                     f'"{term}" is already indexed from the name, subtitle or category')
                    self.assertFalse(words(term) & TRADEMARKS,
                                     f'"{term}" is another company\'s brand')


if __name__ == '__main__':
    result = unittest.main(exit=False, verbosity=2).result
    sys.exit(0 if result.wasSuccessful() else 1)
