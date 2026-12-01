#!/usr/bin/env bash
# Run the same checks from a developer checkout or a hosted Linux runner.
set -euo pipefail
cd "$(dirname "$0")"
run_gradle() {
    if [[ "${GITHUB_ACTIONS:-}" != true ]]; then
        ./gradlew --stacktrace "$@"
        return
    fi
    local log result
    log=$(mktemp "${TMPDIR:-/tmp}/tresfort-gradle.XXXXXXXX")
    if ./gradlew --stacktrace "$@" 2>&1 | tee "$log"; then
        rm -f "$log"
        return 0
    else
        result=$?
    fi
    # Cold hosted runners can share a rate-limited Maven Central IP. Retry
    # only Gradle's dependency GET/HEAD error, using Google's mirror once.
    if ! grep -Eq "Could not (GET|HEAD) 'https://repo[.]maven[.]apache[.]org/maven2/[^']+'[.] Received status code 429" "$log"; then
        rm -f "$log"
        return "$result"
    fi
    rm -f "$log"
    echo 'Maven Central returned 429. Retrying dependency resolution using the Google Cloud Maven Central mirror.'
    echo 'ORG_GRADLE_PROJECT_ciMavenCentralMirror=true' >> "$GITHUB_ENV"
    ./gradlew --stacktrace -PciMavenCentralMirror=true "$@"
}

case "${1:-build}" in
    build)
        run_gradle :core:test :app:testDebugUnitTest :app:lintDebug :app:assembleDebug :app:assembleDebugAndroidTest :app:bundleRelease
        ;;
    emulator)
        run_gradle -PofflineSmoke=true -Pandroid.testoptions.manageddevices.emulator.gpu=swiftshader_indirect :app:pixelApi35DebugAndroidTest
        for screen in today calendar lifting activity plan group account; do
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
