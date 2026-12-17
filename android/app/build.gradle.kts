import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val release = System.getenv("APP_VERSION") ?: "0.1.0"
val build = (System.getenv("APP_BUILD") ?: "1").toInt()
val keystore: String? = System.getenv("ANDROID_KEYSTORE_FILE")

android {
    namespace = "io.github.frameender.alexandarr"
    compileSdk = 36
    defaultConfig {
        applicationId = "io.github.frameender.alexandarr"
        minSdk = 26
        targetSdk = 35
        versionCode = build
        versionName = release
    }
    signingConfigs {
        if (keystore != null) create("release") {
            storeFile = file(keystore)
            storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            keyAlias = "alexandarr"
            keyPassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName(if (keystore != null) "release" else "debug")
        }
    }
    buildFeatures { buildConfig = true }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    // The interface is built in ../ui and copied here before this build.
    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("ui"))
    lint { abortOnError = false; checkReleaseBuilds = false }
    testOptions { unitTests.isReturnDefaultValues = true }
}
kotlin { compilerOptions { jvmTarget.set(JvmTarget.JVM_17) } }

val copyUi by tasks.registering(Sync::class) {
    from(rootProject.file("../ui/dist"))
    into(layout.buildDirectory.dir("ui/ui"))
}
tasks.named("preBuild") { dependsOn(copyUi) }

dependencies {
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
