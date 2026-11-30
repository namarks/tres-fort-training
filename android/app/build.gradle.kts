import com.android.build.api.dsl.ManagedVirtualDevice

plugins {
    id("com.android.application")
    kotlin("android")
    kotlin("plugin.compose")
    kotlin("plugin.serialization")
}

val googleWebClientId = providers.gradleProperty("GOOGLE_WEB_CLIENT_ID").orElse("").get()
require(googleWebClientId.isEmpty() || googleWebClientId.matches(Regex("[a-zA-Z0-9.-]+\\.apps\\.googleusercontent\\.com"))) {
    "GOOGLE_WEB_CLIENT_ID must be the OAuth web client ID issued by Google."
}

android {
    namespace = "com.nmarkspdx.tresfort"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.nmarkspdx.tresfort"
        minSdk = 28
        targetSdk = 36
        versionCode = providers.gradleProperty("TF_VERSION_CODE").orElse("1").get().toInt().also {
            require(it in 1..2_100_000_000) { "TF_VERSION_CODE must be a positive Play version code." }
        }
        versionName = providers.gradleProperty("TF_VERSION_NAME").orElse("0.1").get()
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        testInstrumentationRunnerArguments["clearPackageData"] = "true"
        // The target app is wiped between tests. Store screenshots in the separate test-services APK.
        testInstrumentationRunnerArguments["useTestStorageService"] = "true"
        buildConfigField("String", "GOOGLE_WEB_CLIENT_ID", "\"${googleWebClientId}\"")
    }
    buildTypes {
        debug {
            buildConfigField("boolean", "ALLOW_GARMIN_CONNECTION", "true")
        }
        release {
            val privateResources = providers.gradleProperty("TF_RELEASE_RES").orNull
            val licensedTile = privateResources?.let { file("$it/drawable-nodpi/garmin_connection_art.png").isFile } == true
            buildConfigField("boolean", "ALLOW_GARMIN_CONNECTION", licensedTile.toString())
        }
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    if (providers.gradleProperty("offlineSmoke").orNull == "true") {
        // This overlay applies only to the test invocation, never to a release build.
        sourceSets.getByName("debug").apply {
            manifest.srcFile("src/offlineSmoke/AndroidManifest.xml")
            java.srcDir("src/offlineSmoke/java")
        }
    }
    providers.gradleProperty("TF_RELEASE_RES").orNull?.let { privateResources ->
        sourceSets.getByName("release").res.srcDir(privateResources)
    }
    testOptions.execution = "ANDROIDX_TEST_ORCHESTRATOR"
    testOptions.managedDevices.devices {
        create<ManagedVirtualDevice>("pixelApi35") {
            device = "Pixel 2"
            apiLevel = 35
            systemImageSource = "aosp"
        }
    }
}

kotlin { jvmToolchain(17) }

dependencies {
    implementation(project(":core"))
    val composeBom = platform("androidx.compose:compose-bom:2025.10.01")
    implementation(composeBom)
    androidTestImplementation(composeBom)
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.9.4")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.4")
    implementation("androidx.health.connect:connect-client:1.1.0")
    implementation("androidx.credentials:credentials:1.5.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.5.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")

    testImplementation(kotlin("test-junit"))
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestUtil("androidx.test:orchestrator:1.6.0")
    androidTestUtil("androidx.test.services:test-services:1.6.0")
    androidTestImplementation("androidx.test.services:storage:1.6.0")
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}
