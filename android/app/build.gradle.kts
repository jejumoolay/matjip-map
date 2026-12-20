plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// GitHub Actions가 넣어 주는 값. 로컬 빌드에서는 기본값을 써요.
val repo = System.getenv("GITHUB_REPOSITORY") ?: (project.findProperty("matjip.repo") as String? ?: "owner/matjip-map")
val code = (System.getenv("VERSION_CODE") ?: "1").toInt()
val owner = repo.substringBefore("/")
val name = repo.substringAfter("/")
val webUrl = System.getenv("WEB_URL") ?: "https://${owner.lowercase()}.github.io/$name/"

android {
    namespace = "kr.matjip.map"
    compileSdk = 35

    defaultConfig {
        applicationId = "kr.matjip.map"
        minSdk = 26
        targetSdk = 35
        versionCode = code
        versionName = "1.0.$code"
        buildConfigField("String", "GITHUB_REPO", "\"$repo\"")
        buildConfigField("String", "WEB_URL", "\"$webUrl\"")
    }

    signingConfigs {
        create("release") {
            val ks = System.getenv("KEYSTORE_FILE")
            if (ks != null) {
                storeFile = file(ks)
                storePassword = System.getenv("KEYSTORE_PASSWORD")
                keyAlias = System.getenv("KEY_ALIAS")
                keyPassword = System.getenv("KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (System.getenv("KEYSTORE_FILE") != null) signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
}
