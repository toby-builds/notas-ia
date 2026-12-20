import java.util.Properties

// Notas: envoltorio Android sobre la web que vive en assets/web.
//
// El envoltorio es codigo de framework puro (Activity + WebView + el puente
// AndroidBridge). La unica libreria de terceros es la de los avisos push
// (firebase-messaging), y solo hace algo si hay google-services.json.
// La app de verdad es la web: assets/web.
plugins {
    id("com.android.application")
}

// El perro guardian (avisos push por Firebase) necesita google-services.json,
// que sale de la consola de Firebase y no vive en este repositorio. Sin el
// archivo la app compila y funciona igual, solo que sin avisos.
val hayFirebase = file("google-services.json").exists()
if (hayFirebase) {
    apply(plugin = "com.google.gms.google-services")
}

android {
    namespace = "app.avisos.notas"
    compileSdk = 36

    defaultConfig {
        // App de prueba del asistente de IA: paquete propio, se instala al lado de la Notas
        // de Toby sin pisarla y sin compartir datos con ella.
        applicationId = "com.toby.notas.ia"
        minSdk = 24
        targetSdk = 34
        versionCode = 3
        versionName = "0.3"
    }

    // La llave buena no vive en este repositorio: el workflow la deja en
    // keystore.properties desde un secreto y Gradle firma con ella. Si el
    // archivo falta, la compilacion falla en vez de firmar con otra llave.
    signingConfigs {
        create("release") {
            val archivo = rootProject.file("keystore.properties")
            if (archivo.exists()) {
                val props = Properties()
                archivo.inputStream().use { props.load(it) }
                storeFile = file(props.getProperty("storeFile"))
                storePassword = props.getProperty("storePassword")
                keyAlias = props.getProperty("keyAlias")
                keyPassword = props.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    packaging {
        resources.excludes += setOf("META-INF/*.SF", "META-INF/*.RSA", "META-INF/*.MF")
    }
}

dependencies {
    // El servicio de avisos del perro guardian. Sin google-services.json no
    // recibe identificador y la app sigue funcionando como siempre.
    implementation("com.google.firebase:firebase-messaging:24.1.0")
}
