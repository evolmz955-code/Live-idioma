plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.floatinglingua.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.floatinglingua.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
        val rawKey = System.getenv("GEMINI_API_KEY") ?: ""
        val apiKey = rawKey
            .substringAfter("GEMINI_API_KEY=", rawKey)
            .replace("\"", "")
            .replace("'", "")
            .replace("\u0060", "")
            .replace(Regex("\\s+"), "")
            .takeIf { it.isNotBlank() }
            ?: "YOUR_GEMINI_API_KEY"
        val rawBackendUrl = System.getenv("BACKEND_URL") ?: ""
        val backendUrl = rawBackendUrl
            .substringAfter("BACKEND_URL=", rawBackendUrl)
            .replace("\"", "")
            .replace("'", "")
            .replace("\u0060", "")
            .replace(Regex("\\s+"), "")
            .trimEnd('/')
        buildConfigField("String", "GEMINI_API_KEY", "\"$apiKey\"")
        buildConfigField("String", "BACKEND_URL", "\"$backendUrl\"")
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
