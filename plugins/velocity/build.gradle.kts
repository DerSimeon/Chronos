plugins {
    kotlin("jvm") version "2.5.0"
    // Velocity ships no Kotlin runtime: bundle it, relocated so other Kotlin plugins can't clash.
    id("com.gradleup.shadow") version "9.6.1"
}

group = "io.github.dersimeon"
version = (findProperty("pluginVersion") as String?) ?: "dev"

repositories {
    mavenCentral()
    maven("https://repo.papermc.io/repository/maven-public/")
}

dependencies {
    compileOnly("com.velocitypowered:velocity-api:3.4.0")
}

kotlin {
    // Built against API 3.4 (Java 21); every call used here is unchanged in 4.x, so one jar runs on both.
    compilerOptions.jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_21)
}
java.targetCompatibility = JavaVersion.VERSION_21

tasks.processResources {
    filesMatching("velocity-plugin.json") { expand("version" to project.version) }
}

tasks.shadowJar {
    archiveClassifier.set("")
    relocate("kotlin", "io.github.dersimeon.chronos.libs.kotlin")
    minimize()
}

tasks.build { dependsOn(tasks.shadowJar) }
