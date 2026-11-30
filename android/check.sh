#!/usr/bin/env bash
# Run the same checks from a developer checkout or a hosted Linux runner.
set -euo pipefail
cd "$(dirname "$0")"
case "${1:-build}" in
    build)
        exec ./gradlew --stacktrace :core:test :app:testDebugUnitTest :app:lintDebug :app:assembleDebug :app:assembleDebugAndroidTest :app:bundleRelease
        ;;
    emulator)
        exec ./gradlew --stacktrace -PofflineSmoke=true -Pandroid.testoptions.manageddevices.emulator.gpu=swiftshader_indirect :app:pixelApi35DebugAndroidTest
        ;;
    *)
        echo 'Usage: android/check.sh [build|emulator]' >&2
        exit 2
        ;;
esac
