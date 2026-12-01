# Très Fort for Android

Open the `android/` directory in Android Studio. The app runs on Android 9 (API 28) and later. Build with JDK 17, Android SDK Platform 36 and Build Tools 35.0.0. The checked-in wrapper uses Gradle 8.13 and verifies the distribution checksum.

From `android/`:

```sh
./check.sh build
./gradlew :app:installDebug
```

The debug APK is in `app/build/outputs/apk/debug/`. The build check also assembles an unsigned release bundle under `app/build/outputs/bundle/release/`. Android and the web use the public Google web client ID checked into `gradle.properties` and both Worker configurations. For a separate environment, override `GOOGLE_WEB_CLIENT_ID` with a Gradle property and configure its API to accept the same audience.

For sign-in on a device, register an Android OAuth client for `com.nmarkspdx.tresfort` and the SHA-1 fingerprint of the certificate that signed the installed APK. Run `./gradlew :app:signingReport` for a local debug build or `apksigner verify --print-certs app.apk` for an already signed APK. Each hosted debug build has a temporary signing key. For repeat installs, download the CI artifact `tres-fort-android-device-test`, verify its `SHA256SUMS` and sign the aligned APK locally with the dedicated device-test key. Its SHA-1 is registered in Google Cloud as **Très Fort Android Device Test**. Google Play installs use the Play app-signing certificate.

The `core` JVM tests read shared fixtures from `ios/TresFortTests/Fixtures/`. On a host with emulator acceleration, run `./check.sh emulator` for the clean-install Google sign-in screen and the signed-in offline Today and Calendar journey. Android Test Orchestrator starts a fresh process for each case. This test build removes Internet permission, and the offline journey seeds synthetic account data through the app’s encrypted snapshot format. The nightly and manually dispatched release checks run this on a Linux runner. Live sign-in uses a Google account and a registered certificate. Health Connect, GPS, and Bluetooth require separate acceptance on an Android device.

The Gradle wrapper scripts and JAR come from Gradle's `v8.13.0` tag. Their license is in [gradle/wrapper/LICENSE.txt](gradle/wrapper/LICENSE.txt). Bebas Neue and JetBrains Mono are bundled with their Open Font Licenses ([OFL-BebasNeue.txt](app/src/main/assets/licenses/OFL-BebasNeue.txt), [OFL-JetBrainsMono.txt](app/src/main/assets/licenses/OFL-JetBrainsMono.txt)).

See [Preparing a Google Play candidate](release/README.md) for the draft listing, signing inputs, verification and test-track steps.
