# Reference evidence tools

The reference originals remain unchanged. The historical measurements describe a previous revision and do not approve a new one. Generate a traceable inventory with the action sequences from an independently captured HTML catalogue:

```sh
node scripts/state-registry.mjs test-results/visual/reference/states.json > test-results/state-registry.json
```

For a new measurement, set `VISUAL_REFERENCE` to an independent reference capture directory containing `states.json` and the original PNGs. Run `node scripts/compare-states.mjs docs/reference/Runlane.html test-results/current --layout --approved` with that variable set. The approval check verifies the 134 reference PNG hashes against the repository. It does not approve any app screenshot. Examine `states-measurements.json` for differences, then use `node scripts/check-live-states.mjs test-results/current` for the separate 38-case check. Append retest directories from the same build and browser when necessary. Every open case requires a completed retry.

The current Sentry form includes an organization, a Sentry project and a Runlane project selector alongside the label and credential. The checker verifies the exact number of additional controls and compares the frame and every original control. It retains the full bitmap differences. Only when examining historical captures made before project binding was added, use `RUNLANE_HISTORICAL_SENTRY=1` for the older two-input contract. Never combine builds in one measurement.

Without the catalogue, actions and views are explicitly null. The inventory includes original file hashes, historical reference-image hashes and the 38 formerly differing cases. The expected effects and writes are historical descriptions; geometry and approval remain open until measured and reviewed. Six cases must still match pixel-for-pixel. The 20 text changes and 12 form cases are described in [the historical live report](abnahme-live.md); its approval is not automatically transferred to another revision. New views need separately approved designs covering loading, empty, error and mobile states before implementation.

To assess capture stability, run three independent complete comparisons in **separate directories**, using the same build and environment. Then run the following separately for live and practice captures:

```sh
python3 scripts/check-repeat-stability.py RUN1 RUN2 RUN3 > test-results/repeat-stability.json
```

The command requires the same 134 complete cases and matching recorded environment fields, reports every unequal RGBA pixel and fails on a single difference or missing image. It does not replace comparison against the original or approve live changes. Keep all original captures and diffs. The input reports also retain interaction and mutation results.

```sh
node scripts/check-readme-media.mjs > test-results/readme-media.json
```

This checks the sixteen existing README image references, case-sensitive paths, PNG signatures, alt text and hashes. The present READMEs show overview, board, review and integrations. Hosted rendering, image content, privacy, accessibility, new captures and source approval need separate checks. Images must not be refreshed automatically from the app. Restore a previously approved README image group if a later revision fails review.
