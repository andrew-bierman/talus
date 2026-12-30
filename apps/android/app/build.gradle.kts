import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.compose.compiler)
}

val keystorePropsFile = rootProject.file("keystore.properties")
val keystoreProps = Properties().apply {
    if (keystorePropsFile.isFile) {
        keystorePropsFile.inputStream().use(::load)
    }
}

fun signingValue(key: String): String? =
    providers.environmentVariable(key).orNull?.trim()?.takeIf { it.isNotEmpty() }
        ?: keystoreProps.getProperty(key)?.trim()?.takeIf { it.isNotEmpty() }

val signingKeys = listOf(
    "TALUS_UPLOAD_STORE_FILE",
    "TALUS_UPLOAD_STORE_PASSWORD",
    "TALUS_UPLOAD_KEY_ALIAS",
    "TALUS_UPLOAD_KEY_PASSWORD",
)
val resolvedSigning = signingKeys.associateWith(::signingValue)
val anySigningConfigured = keystorePropsFile.isFile || resolvedSigning.values.any { it != null }
val allSigningConfigured = resolvedSigning.values.all { it != null }

if (anySigningConfigured && !allSigningConfigured) {
    val missing = resolvedSigning.filterValues { it == null }.keys.joinToString(", ")
    throw GradleException(
        "Incomplete Android release signing configuration; missing: $missing. " +
            "Set all four TALUS_UPLOAD_* values via environment variables or apps/android/keystore.properties.",
    )
}

android {
    namespace = "dev.talus.mobile"
    buildToolsVersion = "37.0.0"
    compileSdk {
        version = release(37) { minorApiLevel = 1 }
    }

    defaultConfig {
        applicationId = "com.biermancollective.talus.app"
        minSdk = 26
        targetSdk = 36
        // Both are set in the version tag. maxOf keeps the code valid on main, where the tag has not set it.
        versionCode = maxOf(1, 19001)
        versionName = "0.19.1"
    }

    signingConfigs {
        if (allSigningConfigured) {
            create("release") {
                val storePath = resolvedSigning.getValue("TALUS_UPLOAD_STORE_FILE")!!
                val resolvedStore = rootProject.file(storePath)
                if (!resolvedStore.isFile) {
                    throw GradleException(
                        "TALUS_UPLOAD_STORE_FILE does not exist or is not a file: $storePath",
                    )
                }
                storeFile = resolvedStore
                storePassword = resolvedSigning.getValue("TALUS_UPLOAD_STORE_PASSWORD")
                keyAlias = resolvedSigning.getValue("TALUS_UPLOAD_KEY_ALIAS")
                keyPassword = resolvedSigning.getValue("TALUS_UPLOAD_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            isDebuggable = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            if (allSigningConfigured) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    testOptions {
        // Robolectric UI tests (src/testDebug) need the merged manifest and resources.
        unitTests.isIncludeAndroidResources = true
    }
}

configurations.matching { it.name.contains("UnitTest") }.configureEach {
    exclude(group = "androidx.sqlite", module = "sqlite-bundled-android")
}

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.activity.compose)
    implementation(libs.lifecycle.viewmodel.compose)
    implementation(libs.lifecycle.runtime.compose)
    implementation(libs.compose.material3)
    implementation(libs.sqlite.bundled)
    implementation(libs.maplibre)
    // Debug only: the manifest entry hosts Compose tests and must not ship in the release app.
    debugImplementation(libs.compose.ui.test.manifest)
    "testDebugImplementation"(libs.compose.ui.test.junit4)
    "testDebugImplementation"(libs.robolectric)
    testImplementation(libs.junit)
    testImplementation(libs.json)
    testImplementation("androidx.sqlite:sqlite-bundled-jvm:${libs.versions.sqlite.get()}")
}
