pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
// Activated by check.sh only after Maven Central rate-limits a hosted build.
if (providers.gradleProperty("ciMavenCentralMirror").orNull == "true") {
    val centralMirror = java.net.URI("https://maven-central.storage-download.googleapis.com/maven2/")
    for (repositories in listOf(pluginManagement.repositories, dependencyResolutionManagement.repositories)) {
        repositories.withType<org.gradle.api.artifacts.repositories.MavenArtifactRepository>().forEach { repository ->
            if (repository.url.host == "repo.maven.apache.org") repository.url = centralMirror
        }
    }
}
rootProject.name = "TresFort"
include(":app", ":core")
