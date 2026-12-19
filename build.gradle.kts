plugins {
    id("com.android.application") version "8.13.2" apply false
    // Solo se aplica si hay google-services.json (ver app/build.gradle.kts).
    id("com.google.gms.google-services") version "4.4.2" apply false
}

tasks.register<Delete>("clean") {
    delete(rootProject.layout.buildDirectory)
}
