package io.github.dersimeon.chronos

import com.google.gson.Gson
import com.google.inject.Inject
import com.velocitypowered.api.event.Subscribe
import com.velocitypowered.api.event.proxy.ProxyInitializeEvent
import com.velocitypowered.api.plugin.annotation.DataDirectory
import com.velocitypowered.api.proxy.ProxyServer
import org.slf4j.Logger
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.time.Duration
import java.util.Properties
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Every few seconds, POSTs the proxy's player count and every registered backend (address, reachable, player names)
 * to the Chronos panel's /api/v1/mc/report, authenticated with a service-account token holding the mc:report scope.
 */
class ChronosPlugin @Inject constructor(
    private val proxy: ProxyServer,
    private val logger: Logger,
    @param:DataDirectory private val dataDir: Path,
) {
    private class Config(val endpoint: URI, val token: String, val intervalSeconds: Long)

    // HTTP/1.1: on plain http the default HTTP/2 client sends an h2c upgrade, and the panel's server drops the connection.
    private val http = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(5)).build()
    private val gson = Gson()
    private val running = AtomicBoolean(false)
    @Volatile private var failing = false

    @Subscribe
    fun onInit(@Suppress("UNUSED_PARAMETER") event: ProxyInitializeEvent) {
        val config = loadConfig() ?: return
        proxy.scheduler.buildTask(this, Runnable { tick(config) })
            .repeat(config.intervalSeconds, TimeUnit.SECONDS)
            .schedule()
        logger.info("Reporting to {} every {} s", config.endpoint, config.intervalSeconds)
    }

    private fun loadConfig(): Config? {
        val file = dataDir.resolve("config.properties")
        if (Files.notExists(file)) {
            Files.createDirectories(dataDir)
            Files.writeString(file, DEFAULT_CONFIG)
        }
        val p = Properties().apply { Files.newBufferedReader(file).use { load(it) } }
        val url = p.getProperty("url", "").trim().trimEnd('/')
        val token = p.getProperty("token", "").trim()
        if (url.isEmpty() || token.isEmpty()) {
            logger.warn("Set url and token in {}, then restart the proxy. Not reporting.", file)
            return null
        }
        if (url.startsWith("http://") && !url.startsWith("http://localhost") && !url.startsWith("http://127.0.0.1")) {
            logger.warn("{} is plain http: the token travels unencrypted. Use https.", url)
        }
        val interval = p.getProperty("interval-seconds", "5").trim().toLongOrNull()?.coerceIn(2, 60) ?: 5
        return Config(URI.create("$url/api/v1/mc/report"), token, interval)
    }

    /** Skips a tick while the previous one still runs (slow pings or a slow panel). */
    private fun tick(config: Config) {
        if (!running.compareAndSet(false, true)) return
        try {
            report(config)
        } finally {
            running.set(false)
        }
    }

    private fun report(config: Config) {
        // Ping all backends at once; one that doesn't answer within 3 s counts as offline.
        val pings = proxy.allServers.map { it to it.ping().orTimeout(3, TimeUnit.SECONDS) }
        val servers = pings.map { (server, ping) ->
            val info = server.serverInfo
            mapOf(
                "name" to info.name,
                "address" to "${info.address.hostString}:${info.address.port}",
                "online" to runCatching { ping.join() }.isSuccess,
                "players" to server.playersConnected.map { it.username },
            )
        }
        val body = gson.toJson(mapOf("online" to proxy.playerCount, "servers" to servers))
        val request = HttpRequest.newBuilder(config.endpoint)
            .timeout(Duration.ofSeconds(10))
            .header("Authorization", "Bearer ${config.token}")
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(body))
            .build()
        val error = try {
            val status = http.send(request, HttpResponse.BodyHandlers.discarding()).statusCode()
            if (status in 200..299) null else "HTTP $status${if (status == 401 || status == 403) " (check the token and its mc:report scope)" else ""}"
        } catch (e: Exception) {
            e.message ?: e.javaClass.simpleName
        }
        // Log only when the state changes, not every few seconds.
        if (error != null && !failing) logger.warn("Report to Chronos failed: {}", error)
        if (error == null && failing) logger.info("Reporting to Chronos again")
        failing = error != null
    }

    private companion object {
        val DEFAULT_CONFIG = """
            # Chronos panel URL, e.g. https://chronos.example.com
            url=
            # Service-account API token with the mc:report scope (Access > Service accounts)
            token=
            # Seconds between reports (2-60). The panel shows the proxy as stale after 30 s without one.
            interval-seconds=5
        """.trimIndent() + "\n"
    }
}
