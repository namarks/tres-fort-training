# Très Fort for Android

Open the `android/` directory in Android Studio. The app runs on Android 9 (API 28) and later. Build with JDK 17, Android SDK Platform 36 and Build Tools 35.0.0. The checked-in wrapper uses Gradle 8.13 and verifies the distribution checksum.

From `android/`:

```sh
./check.sh build
./gradlew :app:installDebug
```

The debug APK is in `app/build/outputs/apk/debug/`. The build check also assembles an unsigned release bundle under `app/build/outputs/bundle/release/`. The CI artifact is built without a Google client ID. To try live sign-in, register the package `com.nmarkspdx.tresfort` and the certificate used to sign your APK with Google's Android client. Set the **web** client ID as `GOOGLE_WEB_CLIENT_ID` in your user Gradle properties or pass `-PGOOGLE_WEB_CLIENT_ID=<web-client-id>` when building. The API must accept that same client ID. Get the signing fingerprints for the local debug key with `./gradlew :app:signingReport`.

The `core` JVM tests read shared fixtures from `ios/TresFortTests/Fixtures/`. On a host with emulator acceleration, run `./check.sh emulator` for the clean-install Google sign-in screen and the signed-in offline Today and Calendar journey. Android Test Orchestrator starts a fresh process for each case. This test build removes Internet permission, and the offline journey seeds synthetic account data through the app’s encrypted snapshot format. The nightly and manually dispatched release checks run this on a Linux runner. Live sign-in uses a Google account and a registered certificate. Health Connect, GPS, and Bluetooth require separate acceptance on an Android device.

The Gradle wrapper scripts and JAR come from Gradle's `v8.13.0` tag. Their license is in [gradle/wrapper/LICENSE.txt](gradle/wrapper/LICENSE.txt). Bebas Neue is bundled with its [Open Font License](app/src/main/assets/licenses/OFL-BebasNeue.txt).

See [Preparing a Google Play candidate](release/README.md) for the draft listing, signing inputs, verification and test-track steps.
