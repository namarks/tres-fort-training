#!/usr/bin/env bash
# Run the same checks from a developer checkout or a hosted Linux runner.
set -euo pipefail
cd "$(dirname "$0")"
case "${1:-build}" in
    build)
        exec ./gradlew --stacktrace :core:test :app:testDebugUnitTest :app:lintDebug :app:assembleDebug :app:assembleDebugAndroidTest :app:bundleRelease
        ;;
    emulator)
        ./gradlew --stacktrace -PofflineSmoke=true -Pandroid.testoptions.manageddevices.emulator.gpu=swiftshader_indirect :app:pixelApi35DebugAndroidTest
        for screen in today calendar; do
            name="synthetic-$screen.png"
            path=$(find app/build/outputs/managed_device_android_test_additional_output -name "$name" -type f -size +0c -print -quit)
            if [[ -z "$path" ]]; then
                echo "The emulator completed without collecting $name" >&2
                exit 1
            fi
            echo "Collected $path"
        done
        ;;
    *)
        echo 'Usage: android/check.sh [build|emulator]' >&2
        exit 2
        ;;
esac
