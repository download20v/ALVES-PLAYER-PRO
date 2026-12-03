package com.alvespro.player

import android.app.Activity
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.*
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView
import androidx.media3.ui.TrackSelectionDialogBuilder
import android.app.PictureInPictureParams
import android.os.Build
import android.util.Rational
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.Executors

data class TvChannel(val name: String, val url: String, val id: String = "", val group: String = "")

class MainActivity : Activity() {
    private val io = Executors.newSingleThreadExecutor()
    private val channels = mutableListOf<TvChannel>()
    private lateinit var server: EditText
    private lateinit var username: EditText
    private lateinit var password: EditText
    private lateinit var playlist: EditText
    private lateinit var status: TextView
    private lateinit var list: ListView
    private lateinit var playerView: PlayerView
    private var player: ExoPlayer? = null
    private var current: TvChannel? = null
    private var triedFallback = false
    private var lastSource: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        buildScreen()
        val prefs = getSharedPreferences("alves", MODE_PRIVATE)
        server.setText(prefs.getString("server", "http://zero1.shop:80/"))
        username.setText(prefs.getString("username", ""))
        // Password is intentionally not restored into a visible field.
    }

    private fun buildScreen() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(9, 11, 18))
            setPadding(18, 16, 18, 12)
        }
        val title = TextView(this).apply {
            text = "ALVES PRO  •  PLAYER NATIVO"
            textSize = 22f; setTextColor(Color.WHITE); gravity = Gravity.CENTER_VERTICAL
            setPadding(4, 8, 4, 16)
        }
        root.addView(title)
        server = field("Servidor Xtream (ex.: http://servidor:porta)")
        username = field("Usuário")
        password = field("Senha", true)
        playlist = field("URL da lista M3U (opcional)")
        root.addView(server); root.addView(username); root.addView(password); root.addView(playlist)
        val buttons = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        buttons.addView(actionButton("Entrar com Xtream") { connectXtream() }, LinearLayout.LayoutParams(0, 52, 1f))
        buttons.addView(actionButton("Carregar M3U") { loadM3u() }, LinearLayout.LayoutParams(0, 52, 1f))
        root.addView(buttons)
        status = TextView(this).apply {
            text = "Informe seus dados no aplicativo. A reprodução é feita pelo ExoPlayer nativo."
            setTextColor(Color.rgb(180, 190, 205)); textSize = 13f; setPadding(4, 12, 4, 10)
        }
        root.addView(status)
        playerView = PlayerView(this).apply {
            useController = true
            setShowBuffering(PlayerView.SHOW_BUFFERING_ALWAYS)
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
        }
        root.addView(playerView)
        val close = actionButton("Voltar para canais") { stopPlayback() }
        root.addView(close, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 48))
        val trackButtons = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        trackButtons.addView(actionButton("Áudio") { showTrackSelector(C.TRACK_TYPE_AUDIO, "Faixa de áudio") }, LinearLayout.LayoutParams(0, 46, 1f))
        trackButtons.addView(actionButton("Legendas") { showTrackSelector(C.TRACK_TYPE_TEXT, "Legendas") }, LinearLayout.LayoutParams(0, 46, 1f))
        trackButtons.addView(actionButton("Qualidade") { showTrackSelector(C.TRACK_TYPE_VIDEO, "Qualidade de vídeo") }, LinearLayout.LayoutParams(0, 46, 1f))
        root.addView(trackButtons)
        list = ListView(this).apply {
            setBackgroundColor(Color.rgb(18, 22, 34))
            divider = android.graphics.drawable.ColorDrawable(Color.rgb(45, 52, 68))
            dividerHeight = 1
            visibility = View.VISIBLE
            onItemClickListener = AdapterView.OnItemClickListener { _, _, position, _ ->
                playChannel(channels[position])
            }
        }
        root.addView(list, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(root)
    }

    private fun field(hintText: String, secret: Boolean = false): EditText =
        EditText(this).apply {
            hint = hintText; setHintTextColor(Color.GRAY); setTextColor(Color.WHITE)
            textSize = 15f; isSingleLine = true
            setPadding(12, 5, 12, 5)
            if (secret) inputType = 129
            backgroundTintList = android.content.res.ColorStateList.valueOf(Color.rgb(124, 92, 255))
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 48).apply { bottomMargin = 5 }
        }

    private fun actionButton(label: String, action: () -> Unit) = Button(this).apply {
        text = label; isAllCaps = false; textSize = 13f
        setTextColor(Color.WHITE); setBackgroundColor(Color.rgb(83, 62, 180))
        setOnClickListener { action() }
    }

    private fun connectXtream() {
        val base = server.text.toString().trim().trimEnd('/')
        val user = username.text.toString().trim()
        val pass = password.text.toString()
        if (base.isBlank() || user.isBlank() || pass.isBlank()) {
            message("Preencha servidor, usuário e senha."); return
        }
        getSharedPreferences("alves", MODE_PRIVATE).edit()
            .putString("server", base).putString("username", user).apply()
        status.text = "Conectando ao servidor e carregando canais…"
        io.execute {
            try {
                val query = "username=${enc(user)}&password=${enc(pass)}&action=get_live_streams"
                val payload = JSONTokener(httpGet("$base/player_api.php?$query")).nextValue()
                val arr = when (payload) {
                    is JSONArray -> payload
                    is JSONObject -> {
                        val info = payload.optJSONObject("user_info")
                        if (info != null && info.optString("auth", "1") != "1")
                            throw IllegalStateException("Usuário ou senha recusados pelo servidor.")
                        payload.optJSONArray("streams") ?: payload.optJSONArray("data") ?: jsonAsArray(payload)
                    }
                    else -> throw IllegalStateException("Resposta inesperada do servidor.")
                }
                val loaded = mutableListOf<TvChannel>()
                for (i in 0 until arr.length()) {
                    val item = arr.optJSONObject(i) ?: continue
                    val id = item.optString("stream_id", item.optString("id", ""))
                    if (id.isBlank()) continue
                    val name = item.optString("name", "Canal $id")
                    val ext = item.optString("container_extension", "ts").ifBlank { "ts" }
                    loaded.add(TvChannel(name, "$base/live/${android.net.Uri.encode(user)}/${android.net.Uri.encode(pass)}/$id.$ext", id))
                }
                if (loaded.isEmpty()) throw IllegalStateException("O servidor respondeu, mas não retornou canais ao vivo.")
                runOnUiThread { showChannels(loaded, "Xtream: ${loaded.size} canais carregados.") }
            } catch (e: Exception) { message("Falha ao carregar Xtream: ${e.message ?: "verifique os dados e a conexão"}") }
        }
    }

    private fun jsonAsArray(obj: JSONObject): JSONArray {
        val a = JSONArray()
        for (key in obj.keys()) obj.optJSONObject(key)?.let { a.put(it) }
        return a
    }

    private fun loadM3u() {
        val url = playlist.text.toString().trim()
        if (url.isBlank()) { message("Informe a URL completa da lista M3U."); return }
        status.text = "Baixando e lendo lista M3U…"
        io.execute {
            try {
                val body = httpGet(url).removePrefix("\uFEFF")
                if (body.isBlank()) throw IllegalStateException("O provedor retornou uma lista vazia.")
                if (!body.trimStart().startsWith("#EXTM3U", true)) {
                    throw IllegalStateException("A resposta não começa com #EXTM3U. Confira se o endereço é uma lista M3U.")
                }
                val loaded = parseM3u(body)
                if (loaded.isEmpty()) throw IllegalStateException("A playlist foi recebida, mas não contém canais com URLs HTTP/HTTPS válidas.")
                runOnUiThread { showChannels(loaded, "M3U: ${loaded.size} canais carregados.") }
            } catch (e: Exception) { message("Falha ao ler M3U: ${e.message ?: "URL inválida ou inacessível"}") }
        }
    }

    private fun parseM3u(source: String): List<TvChannel> {
        val result = mutableListOf<TvChannel>()
        var pendingName: String? = null
        var pendingGroup = ""
        var lastGroup = ""
        val attributeRegex = Regex("""([\w-]+)\s*=\s*("[^"]*"|'[^']*'|[^\s]*)""")

        source.removePrefix("\uFEFF").lineSequence().forEach { raw ->
            val line = raw.trim()
            if (line.isEmpty()) return@forEach

            when {
                line.startsWith("#EXTGRP:", ignoreCase = true) -> {
                    lastGroup = line.substringAfter(':').trim()
                }
                line.startsWith("#EXTINF", ignoreCase = true) -> {
                    val comma = line.indexOf(',')
                    val metadata = if (comma >= 0) line.substring(0, comma) else line
                    val displayName = if (comma >= 0) line.substring(comma + 1).trim() else ""
                    val attributes = attributeRegex.findAll(metadata).associate {
                        it.groupValues[1].lowercase() to it.groupValues[2].trim('"', '\'')
                    }
                    pendingName = displayName.ifBlank { attributes["tvg-name"].orEmpty() }.ifBlank { "Canal " + (result.size + 1) }
                    pendingGroup = attributes["group-title"].orEmpty().ifBlank { lastGroup }
                }
                line.startsWith("#") -> Unit
                line.startsWith("http://", ignoreCase = true) || line.startsWith("https://", ignoreCase = true) -> {
                    val name = pendingName ?: "Canal " + (result.size + 1)
                    result.add(TvChannel(name, line, group = pendingGroup.ifBlank { lastGroup }))
                    pendingName = null
                    pendingGroup = ""
                }
                else -> Unit
            }
        }
        return result
    }

    private fun showChannels(items: List<TvChannel>, text: String) {
        channels.clear(); channels.addAll(items)
        list.adapter = ArrayAdapter(this, android.R.layout.simple_list_item_1, channels.map { if (it.group.isNotBlank()) "${it.group}  •  ${it.name}" else it.name }).also {
            list.setOnItemClickListener { _, _, position, _ -> playChannel(channels[position]) }
        }
        status.text = "$text Toque em um canal para iniciar automaticamente."
    }

    private fun playChannel(channel: TvChannel) {
        current = channel; triedFallback = false
        lastSource = channel.url
        playerView.visibility = View.VISIBLE
        list.visibility = View.GONE
        status.text = "Abrindo: ${channel.name}"
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        val httpFactory = DefaultHttpDataSource.Factory()
            .setUserAgent("ALVES-PRO/1.0 (Android Media3)")
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(20000).setReadTimeoutMs(30000)
        val mediaSourceFactory = DefaultMediaSourceFactory(this).setDataSourceFactory(httpFactory)
        if (player == null) {
            val loadControl = DefaultLoadControl.Builder()
                .setBufferDurationsMs(15000, 60000, 2500, 5000)
                .setPrioritizeTimeOverSizeThresholds(true)
                .build()
            player = ExoPlayer.Builder(this).setLoadControl(loadControl).setMediaSourceFactory(mediaSourceFactory).build().also {
                playerView.player = it
                it.addListener(object : Player.Listener {
                    override fun onPlaybackStateChanged(state: Int) {
                        if (state == Player.STATE_READY) status.text = "Reproduzindo: ${current?.name}"
                        if (state == Player.STATE_BUFFERING) status.text = "Carregando transmissão…"
                    }
                    override fun onPlayerError(error: PlaybackException) {
                        val source = lastSource ?: return
                        if (!triedFallback) {
                            triedFallback = true
                            val alternate = if (source.endsWith(".ts", true)) source.removeSuffix(".ts") + ".m3u8"
                                else if (source.endsWith(".m3u8", true)) source.removeSuffix(".m3u8") + ".ts" else null
                            if (alternate != null) {
                                lastSource = alternate
                                status.text = "Tentando formato alternativo…"
                                prepareSource(alternate)
                                return
                            }
                        }
                        status.text = "Não foi possível reproduzir este canal: ${error.errorCodeName}. Verifique o formato ou o acesso do provedor."
                    }
                })
            }
        }
        prepareSource(channel.url)
    }

    private fun prepareSource(uri: String) {
        val item = MediaItem.Builder().setUri(uri).apply {
            when {
                uri.contains(".m3u8", true) -> setMimeType(MimeTypes.APPLICATION_M3U8)
                uri.contains(".ts", true) -> setMimeType(MimeTypes.VIDEO_MP2T)
            }
        }.build()
        player?.apply { setMediaItem(item); prepare(); playWhenReady = true }
    }

    private fun showTrackSelector(trackType: Int, title: String) {
        val activePlayer = player
        if (activePlayer == null) {
            status.text = "Inicie uma transmissão antes de escolher $title."
            return
        }
        TrackSelectionDialogBuilder(this, title, activePlayer, trackType)
            .setShowDisableOption(trackType == C.TRACK_TYPE_TEXT)
            .setAllowAdaptiveSelections(trackType == C.TRACK_TYPE_VIDEO)
            .build()
            .show()
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && player?.isPlaying == true) {
            val params = PictureInPictureParams.Builder()
                .setAspectRatio(Rational(16, 9))
                .build()
            enterPictureInPictureMode(params)
        }
    }

    private fun stopPlayback() {
        player?.stop(); playerView.visibility = View.GONE; list.visibility = View.VISIBLE
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        status.text = "Selecione um canal para reproduzir automaticamente."
    }

    private fun httpGet(address: String): String {
        val connection = (URL(address).openConnection() as HttpURLConnection).apply {
            connectTimeout = 20000; readTimeout = 45000
            setRequestProperty("User-Agent", "ALVES-PRO/1.0")
            instanceFollowRedirects = true
        }
        try {
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val result = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            if (code !in 200..299) throw IllegalStateException("HTTP $code")
            return result
        } finally { connection.disconnect() }
    }

    private fun enc(value: String) = URLEncoder.encode(value, "UTF-8")
    private fun message(text: String) = runOnUiThread { status.text = text }

    override fun onBackPressed() {
        if (playerView.visibility == View.VISIBLE) stopPlayback() else super.onBackPressed()
    }

    override fun onDestroy() {
        playerView.player = null
        player?.release(); player = null
        io.shutdownNow()
        super.onDestroy()
    }
}
