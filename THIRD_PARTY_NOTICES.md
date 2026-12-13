# Third-party notices

The materials identified below are separately licensed. The restricted
[project source license](LICENSE) does not replace their licenses or limit
rights granted by their owners. Preserve these notices when copying the
corresponding material. Names and credits do not imply endorsement.

## Exercise drawings — CC BY-SA 4.0

The PNG artwork under `ios/TresFort/Assets.xcassets/Drawings/` is adapted from
**Workout Guide by Bryl Lim**, based on **Everkinetic** pose artwork. Everkinetic
was created by Greg Priday. Workout Guide expanded the source with additional
exercises and frames, and normalized the assets; its upstream attribution
also records vector tracing of some Everkinetic poses.

- Source: [Workout Guide at commit `aac599224bb9780305239607ef98540b7e0ce389`](https://github.com/bryllim/workout-guide/tree/aac599224bb9780305239607ef98540b7e0ce389),
  directory `packages/workout-guide/assets`.
- Copyright notice: Copyright (c) 2026 Bryl Lim, except for the upstream
  sources identified in [Workout Guide's attribution](https://github.com/bryllim/workout-guide/blob/aac599224bb9780305239607ef98540b7e0ce389/ATTRIBUTION.md).
- Original upstream: [Everkinetic](https://github.com/everkinetic/data).
- Upstream asset license: [Workout Guide LICENSE-ASSETS](https://github.com/bryllim/workout-guide/blob/aac599224bb9780305239607ef98540b7e0ce389/LICENSE-ASSETS).
- License: [Creative Commons Attribution-ShareAlike 4.0 International](https://creativecommons.org/licenses/by-sa/4.0/),
  including its [legal code and warranty disclaimer](https://creativecommons.org/licenses/by-sa/4.0/legalcode.en).
- Changes for Très Fort: selected frames, cropped to the figure, and
  re-encoded as grayscale PNG. The exact exercise/frame selection and source
  revision are in [scripts/exercise_drawings.json](scripts/exercise_drawings.json);
  [scripts/bundle_exercise_drawings.py](scripts/bundle_exercise_drawings.py)
  performs the conversion. Workout Guide's pinned
  [manifest](https://github.com/bryllim/workout-guide/blob/aac599224bb9780305239607ef98540b7e0ce389/packages/workout-guide/manifest.json)
  retains its original-source attribution and prior changes.

Très Fort's contributions to these adapted drawing PNGs are also licensed
under **CC BY-SA 4.0**. These drawings may be reused under that license,
including its attribution and ShareAlike conditions. The project source
license's evaluation-only and permission-required restrictions do **not**
apply to these separately licensed drawings.

## Exercise photographs and source data — Unlicense

The photograph frames under `ios/TresFort/Assets.xcassets/Demos/` come from
[yuhonas/free-exercise-db](https://github.com/yuhonas/free-exercise-db), whose
upstream project publishes its data and imagery under the
[Unlicense](https://github.com/yuhonas/free-exercise-db/blob/main/LICENSE.md).
The upstream project credits Ollie Jennings for the original exercise dataset.

[scripts/bundle_foundational_demos.py](scripts/bundle_foundational_demos.py)
records the exercise-to-source mappings. It scales the selected JPEG images
to a maximum 256-pixel edge and re-encodes them as PNG; exercises with a bundled
drawing are skipped. The import script does not record a pinned upstream
revision. The exercise seed/import scripts also identify free-exercise-db as
a source of catalog data. Its separately licensed material remains outside
the restricted project source license. The upstream Unlicense includes its
own warranty and liability disclaimer.

## Fonts — SIL Open Font License 1.1

**Bebas Neue** is by the Bebas Neue Project Authors / Dharma Type. The bundled
font includes its 2019 copyright notice; the upstream license also retains
the 2010 Dharma Type notice. **JetBrains Mono** is by the JetBrains Mono
Project Authors, copyright 2020.

The fonts retain the **SIL Open Font License, version 1.1**. Complete notices
and license text accompany their copies:

| Copy | Bebas Neue | JetBrains Mono |
| --- | --- | --- |
| Android | [OFL-BebasNeue.txt](android/app/src/main/assets/licenses/OFL-BebasNeue.txt) | [OFL-JetBrainsMono.txt](android/app/src/main/assets/licenses/OFL-JetBrainsMono.txt) |
| iOS | [OFL-BebasNeue.txt](ios/TresFort/Fonts/OFL-BebasNeue.txt) | [OFL-JetBrainsMono.txt](ios/TresFort/Fonts/OFL-JetBrainsMono.txt) |
| Web app | [OFL-BebasNeue.txt](web/public/assets/OFL-BebasNeue.txt) | [OFL-JetBrainsMono.txt](web/public/assets/OFL-JetBrainsMono.txt) |
| Website | [OFL-BebasNeue.txt](website/public/assets/OFL-BebasNeue.txt) | [OFL-JetBrainsMono.txt](website/public/assets/OFL-JetBrainsMono.txt) |

## Suggested segment maps — December 2026 snapshot

The street and trail files under `web/public/assets/` are derivatives for
display and place matching. Très Fort selected features, clipped regional
lines to boundaries and compressed the geometry. Coverage and trail access
can change. Consult the land manager for current rules and closures.
Preserve the [map credits and Metro attribution](web/public/map-credits.html)
with the data.

- **San Francisco Public Works** supplies San Francisco street lines and
  neighborhood names through DataSF’s
  [Streets – Active and Retired](https://data.sf.gov/d/3psu-pn9h) under the
  [Open Data Commons Public Domain Dedication and License](https://opendatacommons.org/licenses/pddl/1-0/).
- **U.S. Census Bureau** supplies [2025 TIGER/Line](https://www.census.gov/geographies/mapping-files/time-series/geo/tiger-line-file.2025.html)
  roads, places and county boundaries. The [Census Bureau’s terms](https://catalog.data.gov/dataset/series-information-for-all-roads-county-based-tiger-line-shapefiles-current)
  permit reuse of these public-domain files with source acknowledgment.
  TIGER/Line is a registered trademark of the U.S. Census Bureau.
- **U.S. Geological Survey** supplies [public-domain National Digital Trails](https://www.usgs.gov/national-digital-trails/how-access-or-view-usgs-trails-dataset-0).
  The nine-county Bay Area trail layer selects
  [land trails](https://carto.nationalmap.gov/arcgis/rest/services/transportation/MapServer/37)
  with `trailtype=Terra Trail` and `bicycle=Y` or `Yes`.
- **Metro Data Resource Center** supplies the
  [Regional Land Information System (RLIS) trails](https://www.arcgis.com/home/item.html?id=ebf84e990309466fa2b3d7262dda07cc)
  for Clackamas, Multnomah and Washington counties in Oregon. The derivative
  uses `MTNBIKE=Yes` and `STATUS=Open` or `Open_Fee`. Metro retains its rights
  in the data and offers them directly under the
  [RLIS Open Database End User License Agreement](https://rlisdiscovery.oregonmetro.gov/pages/open-database-license).
  Preserve Metro’s attribution and license link when redistributing the data.
  The project license adds no restrictions to Metro’s data.

## Package dependencies and provider names

The Android build includes the upstream Gradle 8.13 wrapper. Its scripts and
JAR retain the [upstream license and notices](android/gradle/wrapper/LICENSE.txt).
The Google sign-in mark identifies Google’s authentication service. Its use is
subject to the [Google sign-in branding guidelines](https://developers.google.com/identity/branding-guidelines).

The vendored planning compiler embeds `marked` and `yaml`. Their copyright
and license notices are included beside it: [Marked's MIT and Markdown
notices](scripts/vendor/planning/LICENSE-marked.txt) and
[yaml's ISC license](scripts/vendor/planning/LICENSE-yaml.txt). See the
[compiler provenance](scripts/vendor/planning/README.md) for the exact source
revision and bundle hash. These embedded dependencies retain their licenses
and are outside the restricted project source license.

Dependencies installed through the package managers retain their upstream
licenses. The repository lockfiles identify the selected versions. Preserve
their applicable notices when distributing builds that include them; this
document does not relicense dependency code.

Provider names and marks identify their respective services and owners.
Neither the project license nor this notice grants trademark rights in
third-party brands or access to their APIs and services.
