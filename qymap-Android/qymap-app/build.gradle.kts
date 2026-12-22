import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
}

val keystorePropsFile = rootProject.file("keystore.properties")
val keystoreProps = Properties().apply {
    if (keystorePropsFile.isFile) {
        keystorePropsFile.inputStream().use { load(it) }
    }
}

fun signingProp(key: String, envKey: String): String? {
    return keystoreProps.getProperty(key)?.takeIf { it.isNotBlank() }
        ?: System.getenv(envKey)?.takeIf { it.isNotBlank() }
}

val releaseStorePath = signingProp("storeFile", "QYMAP_KEYSTORE_FILE")
val releaseStorePassword = signingProp("storePassword", "QYMAP_KEYSTORE_PASSWORD")
val releaseKeyAlias = signingProp("keyAlias", "QYMAP_KEY_ALIAS")
val releaseKeyPassword = signingProp("keyPassword", "QYMAP_KEY_PASSWORD")
val hasReleaseSigning = !releaseStorePath.isNullOrBlank() &&
    !releaseStorePassword.isNullOrBlank() &&
    !releaseKeyAlias.isNullOrBlank() &&
    !releaseKeyPassword.isNullOrBlank() &&
    rootProject.file(releaseStorePath).isFile

android {
    namespace = "com.qingyuan.communitymap"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.qingyuan.communitymap"
        minSdk = 26
        targetSdk = 34
        versionCode = 30
        versionName = "3.8.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = rootProject.file(releaseStorePath!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
                enableV1Signing = false
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        debug {
            // 保持与线上域名及现有高德配置相同的包名，使用独立调试证书签名
            isDebuggable = true
        }
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        buildConfig = true
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }

    lint {
        // R5：恢复质量门槛——Lint 错误阻断构建，发布构建同样执行 Lint 检查
        abortOnError = true
        checkReleaseBuilds = true
        // 逐项豁免需给出理由：本工程允许历史遗留的已弃用 API 调用（如 FileChooserParams
        // 旧式回调），它们仍为功能必需；以 warning 形式保留可见性，不批量关闭检查
        warning += "ObsoleteSdkInt"
    }
}

dependencies {
    implementation(libs.androidx.webkit)
    implementation(libs.androidx.exifinterface)
    implementation(libs.mlkit.text.recognition.chinese)

    testImplementation(libs.junit)
    testImplementation(libs.org.json)

    androidTestImplementation(libs.androidx.test.ext.junit)
    androidTestImplementation(libs.androidx.test.runner)
}
