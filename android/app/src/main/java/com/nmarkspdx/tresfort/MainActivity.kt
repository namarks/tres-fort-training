package com.nmarkspdx.tresfort

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.nmarkspdx.tresfort.core.TrainingSnapshot
import java.time.LocalDate
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val store = TrainingStore.get(this)
        setContent {
            val model by store.state.collectAsStateWithLifecycle()
            val scope = rememberCoroutineScope()
            TrainingTheme {
                val access = model.access
                when {
                    model.starting -> LoadingTraining()
                    access == null -> Welcome(model, onGoogle = { create ->
                        scope.launch { store.signIn(this@MainActivity, create) }
                    }, onLink = { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://app.tresfort.app/#settings/sign-in"))) })
                    else -> key(access) {
                        MemberHome(model, store, access)
                    }
                }
            }
        }
    }
}

@Composable private fun Welcome(model: AppState, onGoogle: (Boolean) -> Unit, onLink: () -> Unit) {
    Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize()) {
        Column(Modifier.safeDrawingPadding().fillMaxSize().verticalScroll(rememberScrollState())
            .padding(horizontal = 28.dp, vertical = 32.dp),
            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
            Image(painterResource(R.drawable.fort_foreground), null,
                Modifier.size(88.dp).clip(CircleShape).background(heroNavy))
            Spacer(Modifier.height(20.dp))
            Text("Très Fort", fontFamily = displayFace, style = MaterialTheme.typography.displayLarge)
            Text("Everything you train. One plan.", style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(46.dp))
            model.message?.let { Text(it, textAlign = TextAlign.Center); Spacer(Modifier.height(12.dp)) }
            OutlinedButton(onClick = { onGoogle(false) }, enabled = !model.busy && BuildConfig.GOOGLE_WEB_CLIENT_ID.isNotBlank(),
                modifier = Modifier.testTag("googleSignIn").fillMaxWidth().heightIn(min = 52.dp)) {
                Text(if (model.busy) "Signing in…" else "Continue with Google")
            }
            if (BuildConfig.GOOGLE_WEB_CLIENT_ID.isBlank()) {
                Text("Google sign-in is unavailable in this build.", modifier = Modifier.padding(top = 12.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (model.unknownGoogle) {
                Button(onClick = { onGoogle(true) }, enabled = !model.busy, modifier = Modifier.fillMaxWidth()) {
                    Text("Create a new account with Google")
                }
            }
            Spacer(Modifier.height(20.dp))
            Text("Already train with Très Fort? Link Google to your existing account before signing in here.",
                style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center)
            TextButton(onClick = onLink) { Text("Open sign-in settings on the web") }
        }
    }
}

@Composable private fun LoadingTraining() {
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Box(contentAlignment = Alignment.Center) {
            CircularProgressIndicator(Modifier.semantics { contentDescription = "Opening training" })
        }
    }
}

@Composable private fun MemberHome(model: AppState, store: TrainingStore, access: MemberAccess) {
    val scope = rememberCoroutineScope()
    var today by remember { mutableStateOf(LocalDate.now()) }
    LaunchedEffect(Unit) { while (true) { today = LocalDate.now(); delay(30_000) } }
    var tab by rememberSaveable { mutableStateOf("Today") }
    var selected by rememberSaveable { mutableStateOf(today.toString()) }
    var confirmSignOut by rememberSaveable { mutableStateOf(false) }
    val openCalendar: (LocalDate) -> Unit = { selected = it.toString(); tab = "Calendar" }
    BackHandler(tab != "Today" && !confirmSignOut) { tab = "Today" }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        bottomBar = {
            NavigationBar(containerColor = MaterialTheme.colorScheme.surface) {
                listOf("Today", "Calendar", "Account").forEach { destination ->
                    NavigationBarItem(selected = tab == destination, onClick = { tab = destination },
                        icon = { TabIcon(destination) }, label = { Text(destination) })
                }
            }
        },
    ) { insets ->
        Column(Modifier.fillMaxSize().padding(insets).consumeWindowInsets(insets)) {
            Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 8.dp, top = 6.dp, bottom = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text(tab, modifier = Modifier.semantics { heading() }, fontFamily = displayFace,
                    style = MaterialTheme.typography.headlineLarge)
                if (tab != "Account") TextButton(enabled = !model.busy, onClick = { scope.launch { store.tryRefresh(access) } }) {
                    Text("Refresh")
                }
            }
            if (model.busy) LinearProgressIndicator(modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Refreshing training" })
            model.message?.let {
                Text(it, modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant).padding(12.dp),
                    style = MaterialTheme.typography.bodyMedium)
            }
            val snapshot = model.snapshot
            when {
                tab == "Account" -> Column(Modifier.padding(18.dp)) {
                    Button(onClick = { confirmSignOut = true }) { Text("Sign out") }
                }
                snapshot == null -> if (!model.busy) TextButton(onClick = { scope.launch { store.tryRefresh(access) } }) { Text("Try again") }
                tab == "Calendar" -> TrainingCalendar(snapshot, today, LocalDate.parse(selected), onDate = { selected = it.toString() })
                else -> TodayPage(snapshot, today, openCalendar)
            }
        }
    }
    if (confirmSignOut) AlertDialog(onDismissRequest = { confirmSignOut = false },
        title = { Text("Sign out of Très Fort?") },
        text = { Text("Your saved calendar will be removed from this device.") },
        confirmButton = { TextButton(onClick = { confirmSignOut = false; scope.launch { store.signOut() } }) { Text("Sign out") } },
        dismissButton = { TextButton(onClick = { confirmSignOut = false }) { Text("Cancel") } })
}

@Composable private fun TabIcon(tab: String) {
    val color = LocalContentColor.current
    Canvas(Modifier.size(22.dp)) {
        val unit = size.minDimension / 24f
        val line = 1.8f * unit
        fun point(x: Int, y: Int) = androidx.compose.ui.geometry.Offset(x * unit, y * unit)
        fun segment(x: Int, y: Int, xx: Int, yy: Int) = drawLine(color, point(x,y), point(xx,yy), line)
        when (tab) {
            "Today" -> {
                segment(2,11,12,3); segment(12,3,22,11)
                segment(5,9,5,21); segment(5,21,19,21); segment(19,21,19,9)
            }
            "Calendar" -> {
                drawRect(color, point(3,5), androidx.compose.ui.geometry.Size(18*unit,16*unit),
                    style = androidx.compose.ui.graphics.drawscope.Stroke(line))
                segment(3,10,21,10); segment(7,3,7,7); segment(17,3,17,7)
            }
            else -> {
                drawCircle(color, 4*unit, point(12,7), style = androidx.compose.ui.graphics.drawscope.Stroke(line))
                drawArc(color, 180f, 180f, false, point(3,13), androidx.compose.ui.geometry.Size(18*unit,16*unit),
                    style = androidx.compose.ui.graphics.drawscope.Stroke(line))
            }
        }
    }
}
