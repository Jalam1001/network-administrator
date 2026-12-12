package io.github.jalam1001.netadmin.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.jalam1001.netadmin.Tone

val CardShape = RoundedCornerShape(14.dp)

@Composable
fun AppCard(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val c = LocalAppColors.current
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = CardShape,
        color = c.surface,
        border = BorderStroke(1.dp, c.border),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp), content = content)
    }
}

@Composable
fun SectionTitle(text: String, modifier: Modifier = Modifier) {
    Text(text, style = MaterialTheme.typography.titleMedium, modifier = modifier.semantics { heading() })
}

@Composable
fun Note(text: String, tone: Tone = Tone.NEUTRAL, modifier: Modifier = Modifier) {
    val c = LocalAppColors.current
    Text(text, style = MaterialTheme.typography.bodyMedium, color = if (tone == Tone.NEUTRAL) c.muted else c.tone(tone),
        modifier = modifier)
}

@Composable
fun Dot(tone: Tone) {
    Box(Modifier.size(10.dp).background(LocalAppColors.current.tone(tone), CircleShape))
}

@Composable
fun Pill(text: String, tone: Tone, modifier: Modifier = Modifier) {
    val c = LocalAppColors.current
    val col = c.tone(tone)
    Row(
        modifier
            .border(1.dp, col, RoundedCornerShape(50))
            .padding(horizontal = 12.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Dot(tone)
        Spacer(Modifier.width(8.dp))
        Text(text, style = MaterialTheme.typography.labelMedium, color = col)
    }
}

@Composable
fun Banner(title: String, body: String, tone: Tone = Tone.WARN) {
    val c = LocalAppColors.current
    val col = c.tone(tone)
    Box(
        Modifier
            .fillMaxWidth()
            .background(col.copy(alpha = 0.10f), RoundedCornerShape(10.dp))
            .border(1.dp, col, RoundedCornerShape(10.dp))
            .padding(12.dp)
    ) {
        Column {
            Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Bold, color = c.text)
            Text(body, style = MaterialTheme.typography.bodyMedium, color = c.text)
        }
    }
}

/** A label and value; a missing value reads "Unknown". */
@Composable
fun KeyValue(label: String, value: String?, mono: Boolean = false, source: String? = null) {
    val c = LocalAppColors.current
    Column(Modifier.fillMaxWidth().padding(vertical = 2.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = c.muted)
        if (value.isNullOrEmpty()) {
            Text("Unknown", style = MaterialTheme.typography.bodyLarge, color = c.pending,
                fontWeight = FontWeight.Normal)
        } else {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(value, style = MaterialTheme.typography.bodyLarge, color = c.text,
                    fontFamily = if (mono) FontFamily.Monospace else FontFamily.Default,
                    modifier = Modifier.weight(1f, fill = false))
                if (source != null) {
                    Spacer(Modifier.width(8.dp))
                    Tag(source)
                }
            }
        }
    }
}

@Composable
fun Tag(text: String) {
    val c = LocalAppColors.current
    Text(text, style = MaterialTheme.typography.labelMedium, color = c.accent,
        modifier = Modifier.background(c.accentSoft, RoundedCornerShape(6.dp)).padding(horizontal = 6.dp, vertical = 2.dp))
}

@Composable
fun BackLink(onBack: () -> Unit) {
    val c = LocalAppColors.current
    Row(
        Modifier
            .testTag("back-link")
            .clickable(role = Role.Button, onClickLabel = "Back to dashboard", onClick = onBack)
            .padding(vertical = 8.dp, horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(AppIcons.back, contentDescription = null, tint = c.accent, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(6.dp))
        Text("Dashboard", style = MaterialTheme.typography.labelLarge, color = c.accent)
    }
}

@Composable
fun ModuleIcon(id: String, big: Boolean = false) {
    val c = LocalAppColors.current
    Box(
        Modifier
            .size(if (big) 52.dp else 44.dp)
            .background(c.accentSoft, RoundedCornerShape(12.dp)),
        contentAlignment = Alignment.Center,
    ) {
        Icon(AppIcons.forModule(id), contentDescription = null, tint = c.accent,
            modifier = Modifier.size(if (big) 30.dp else 26.dp))
    }
}

@Composable
fun BulletList(items: List<String>) {
    val c = LocalAppColors.current
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        for (i in items) {
            Row {
                Text("•", color = c.accent, style = MaterialTheme.typography.bodyLarge)
                Spacer(Modifier.width(8.dp))
                Text(i, style = MaterialTheme.typography.bodyLarge, color = c.text)
            }
        }
    }
}
