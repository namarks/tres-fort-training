package com.nmarkspdx.tresfort.plan

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.*

@Composable
internal fun WorkoutEditor(workout:JsonObject,version:Int,busy:Boolean,save:(String,JsonObject)->Unit) {
    val path = "/api/workouts/" + workout.txt("id")
    var name by remember { mutableStateOf(workout.txt("name").orEmpty()) }
    var notes by remember { mutableStateOf(workout.txt("notes").orEmpty()) }
    OutlinedTextField(name,{name=it},label={Text("Workout name")},singleLine=true)
    OutlinedTextField(notes,{notes=it},label={Text("Workout notes")})
    TextButton(enabled=!busy && name.isNotBlank(),onClick={
        save("Edit workout",planWrite("PATCH",path,buildJsonObject { put("name",name.trim());put("notes",notes);put("expected_version",version) }))
    }) { Text("Save workout details") }
    var editing by remember { mutableStateOf<String?>(null) }
    workout.rows("exercises").forEach { row ->
        val id = row.txt("id") ?: return@forEach
        ElevatedCard(modifier=Modifier.fillMaxWidth()) {
            Column(Modifier.padding(12.dp)) {
                Text(row.txt("exercise_name") ?: "Exercise",style=MaterialTheme.typography.titleMedium)
                if (editing == id) {
                    SlotFields(row,version,"$path/exercises/$id",busy,save)
                    TextButton(onClick={editing=null}) { Text("Close editor") }
                } else TextButton(onClick={editing=id}) { Text("Edit prescription") }
            }
        }
    }
    if (editing == "+") {
        SlotFields(null,version,"$path/exercises",busy,save)
        TextButton(onClick={editing=null}) { Text("Cancel") }
    } else OutlinedButton(onClick={editing="+"}) { Text("Add exercise") }
}

@Composable
private fun SlotFields(slot:JsonObject?,version:Int,path:String,busy:Boolean,save:(String,JsonObject)->Unit) {
    var exercise by remember { mutableStateOf(slot?.txt("exercise_name").orEmpty()) }
    var sets by remember { mutableStateOf(slot?.txt("target_sets") ?: "3") }
    var reps by remember { mutableStateOf(slot?.txt("target_reps") ?: "8") }
    var maxReps by remember { mutableStateOf(slot?.txt("target_reps_max").orEmpty()) }
    var rpe by remember { mutableStateOf(slot?.txt("target_rpe").orEmpty()) }
    var duration by remember { mutableStateOf(slot?.txt("target_duration_s").orEmpty()) }
    var rest by remember { mutableStateOf(slot?.txt("rest_seconds") ?: "90") }
    var load by remember { mutableStateOf(slot?.txt("target_weight").orEmpty()) }
    var unit by remember { mutableStateOf(slot?.txt("target_weight_unit") ?: "lb") }
    var cues by remember { mutableStateOf(slot?.txt("cues").orEmpty()) }
    var warm by remember { mutableStateOf(slot?.txt("is_warmup") == "1") }
    var remove by remember { mutableStateOf(false) }
    if (slot==null) OutlinedTextField(exercise,{exercise=it},label={Text("Exercise name")},singleLine=true)
    Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(sets,{sets=it},Modifier.weight(1f),label={Text("Sets")},singleLine=true)
        OutlinedTextField(reps,{reps=it},Modifier.weight(1f),label={Text("Reps")},singleLine=true)
    }
    Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(maxReps, {maxReps=it}, Modifier.weight(1f), label={Text("Max reps")}, singleLine=true)
        OutlinedTextField(rpe, {rpe=it}, Modifier.weight(1f), label={Text("Target RPE")}, singleLine=true)
    }
    Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(load,{load=it},Modifier.weight(1f),label={Text("Load")},singleLine=true)
        Choice(unit,listOf("lb","kg"),"Load unit") {unit=it}
    }
    OutlinedTextField(duration,{duration=it},label={Text("Timed set (seconds, optional)")},singleLine=true)
    OutlinedTextField(rest,{rest=it},label={Text("Rest (seconds)")},singleLine=true)
    OutlinedTextField(cues,{cues=it},label={Text("Cues")})
    Row { Checkbox(warm,{warm=it}); Text("Warm-up",Modifier.padding(top=12.dp)) }
    val valid = sets.toIntOrNull()?.let{it>0}==true && reps.toIntOrNull()?.let{it>=0}==true &&
        rest.toIntOrNull()?.let{it>=0}==true && (load.isBlank() || load.toDoubleOrNull()?.isFinite()==true) &&
        (duration.isBlank() || duration.toIntOrNull()?.let{it>0}==true) &&
        (maxReps.isBlank() || maxReps.toIntOrNull()?.let { it >= (reps.toIntOrNull() ?: 0) } == true) &&
        (rpe.isBlank() || rpe.toDoubleOrNull()?.let { it in 1.0..10.0 } == true)
    Button(enabled=!busy && valid && exercise.isNotBlank(),onClick={
        val body=buildJsonObject {
            if(slot==null) put("exercise",exercise.trim())
            put("target_sets",sets.toInt());put("target_reps",reps.toInt());put("target_reps_max", maxReps.toIntOrNull())
            put("target_rpe", rpe.toDoubleOrNull());put("rest_seconds",rest.toInt())
            put("target_weight",load.toDoubleOrNull());put("target_weight_unit",unit);put("target_duration_s",duration.toIntOrNull())
            put("cues",cues);put("is_warmup",warm);put("expected_version",version)
        }
        save("Save exercise",planWrite(if(slot==null) "POST" else "PATCH",path,body))
    }) { Text("Save exercise") }
    if(slot!=null) {
        if(slot.txt("exercise_id")=="ex_outdoor_run") RunStepEditor(slot,version,path,busy,save)
        TextButton(enabled=!busy,onClick={remove=true}) {Text("Remove exercise")}
        if(remove) AlertDialog(onDismissRequest={remove=false},title={Text("Remove this exercise?")},text={Text("Previously logged sets remain in your history.")},
            confirmButton={TextButton(onClick={remove=false;save("Remove exercise",planWrite("DELETE","$path?expected_version=$version"))}){Text("Remove")}},
            dismissButton={TextButton(onClick={remove=false}){Text("Cancel")}})
    }
}

@Composable
private fun Choice(value:String, items:List<String>,label:String,onChoose:(String)->Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        TextButton(onClick={open=true}) { Text("$label · $value") }
        DropdownMenu(open,{open=false}) {
            items.forEach { DropdownMenuItem(text={Text(it)},onClick={open=false;onChoose(it)}) }
        }
    }
}

@Composable
private fun RunStepEditor(slot:JsonObject,version:Int,path:String,busy:Boolean,save:(String,JsonObject)->Unit) {
    var items by remember { mutableStateOf((slot.txt("run_steps")?.let { Json.parseToJsonElement(it) } as? JsonArray)?.toList().orEmpty()) }
    var repeatCount by remember { mutableStateOf("2") }
    var groupSize by remember { mutableStateOf("2") }
    var kind by remember { mutableStateOf("work") }
    var measure by remember { mutableStateOf("seconds") }
    var amount by remember { mutableStateOf("60") }
    var target by remember { mutableStateOf("none") }
    var lower by remember { mutableStateOf("") }
    var upper by remember { mutableStateOf("") }
    fun name(step:JsonObject):String {
        val distance=step.txt("distance_m")
        val goal=step["target"] as? JsonObject
        val range=when(goal?.txt("type")) {
            "heart_rate" -> " · " + goal.txt("min_bpm")+"–"+goal.txt("max_bpm")+" bpm"
            "pace" -> " · " + goal.txt("fastest_s_per_km")+"–"+goal.txt("slowest_s_per_km")+" s/km"
            else -> ""
        }
        return (step.txt("kind") ?: "Step") + " · " + (distance?.let { "$it m" } ?: (step.txt("duration_s")+" s")) + range
    }
    Text("Planned run steps",style=MaterialTheme.typography.titleMedium)
    items.forEachIndexed { i,el ->
        val obj=el.jsonObject
        Row {
            val desc=if(obj["repeat"] != null) obj.txt("repeat")+"× "+obj.rows("steps").joinToString(", "){name(it)} else name(obj)
            Text(desc,Modifier.weight(1f))
            TextButton(onClick={if(i>0){items=items.toMutableList().apply{add(i-1,removeAt(i))}}},enabled=i>0) {Text("Up")}
            TextButton(onClick={items=items.filterIndexed { j,_->j!=i }}) { Text("Remove") }
        }
    }
    Choice(kind,listOf("warmup","work","recovery","cooldown"),"Step") { kind=it }
    Choice(measure,listOf("seconds","meters"),"End after") { measure=it }
    OutlinedTextField(amount,{amount=it},label={Text(measure)},singleLine=true)
    Choice(target,listOf("none","pace","heart rate"),"Target") {target=it}
    if(target!="none") Row(horizontalArrangement=Arrangement.spacedBy(6.dp)) {
        val units=if(target=="pace") "s/km" else "bpm"
        OutlinedTextField(lower,{lower=it},Modifier.weight(1f),label={Text("Low ($units)")},singleLine=true)
        OutlinedTextField(upper,{upper=it},Modifier.weight(1f),label={Text("High ($units)")},singleLine=true)
    }
    val range=if(target=="pace") 120..1200 else 40..230
    val validGoal=target=="none" || ((lower.toIntOrNull() ?: -1) in range && (upper.toIntOrNull() ?: -1) in range && lower.toInt()<=upper.toInt())
    val validAmount=if(measure=="seconds") (amount.toIntOrNull() ?: 0) in 1..21600 else amount.toDoubleOrNull()?.let{it>0 && it<=100000}==true
    fun expanded(list:List<JsonElement>)=list.sumOf{ val o=it.jsonObject; (o.txt("repeat")?.toIntOrNull() ?: 1) * (o.rows("steps").size.takeIf{n->n>0} ?: 1) }
    TextButton(enabled=validGoal && validAmount && items.size<50 && expanded(items)<200,onClick={
        items=items+buildJsonObject {
            put("kind",kind)
            if(measure=="seconds") put("duration_s",amount.toInt()) else put("distance_m",amount.toDouble())
            if(target!="none") putJsonObject("target"){
                val pace=target=="pace";put("type",if(pace)"pace" else "heart_rate")
                put(if(pace)"fastest_s_per_km" else "min_bpm",lower.toInt())
                put(if(pace)"slowest_s_per_km" else "max_bpm",upper.toInt())
            }
        }
    }) { Text("Add step") }
    Row(horizontalArrangement=Arrangement.spacedBy(6.dp)){
        OutlinedTextField(groupSize,{groupSize=it},Modifier.weight(1f),label={Text("Last N steps")},singleLine=true)
        OutlinedTextField(repeatCount,{repeatCount=it},Modifier.weight(1f),label={Text("Repeats")},singleLine=true)
    }
    val n=groupSize.toIntOrNull() ?: 0; val times=repeatCount.toIntOrNull() ?: 0
    TextButton(enabled=n in 1..minOf(10,items.size) && times in 2..50 && items.takeLast(n.coerceIn(0,10)).all{it.jsonObject["repeat"]==null} &&
        expanded(items)+n*(times-1)<=200,onClick={items=items.dropLast(n)+buildJsonObject {put("repeat",times);put("steps",JsonArray(items.takeLast(n)))}}) {Text("Group as repeat")}
    Button(enabled=!busy,onClick={save("Update run steps",planWrite("PATCH",path,buildJsonObject {put("expected_version",version);put("run_steps",if(items.isEmpty()) JsonNull else JsonArray(items))}))}) {Text("Save run steps")}
}
