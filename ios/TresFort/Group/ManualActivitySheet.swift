import SwiftUI

/// One sport log for Today and Shared activity. The calendar and recent
/// history supply suggestions for the picker, never a preselected sport.
struct LogActivitySheet: View {
    @ObservedObject var groupModel: GroupModel
    var now: () -> Date = Date.init
    var plannedName: String?

    var body: some View {
        ManualActivitySheet(group: groupModel, now: now, plannedName: plannedName)
            .task {
                if groupModel.intervalsStatus == nil { await groupModel.refreshMe() }
            }
    }
}

private struct ManualActivitySheet: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var group: GroupModel
    private let now: () -> Date

    @State private var draft: ManualSportDraft
    @State private var entryID = UUID().uuidString
    @State private var date: Date
    @State private var saving = false
    @State private var failure: String?
    @State private var notice: String?
    @State private var choosing = false
    @FocusState private var focusedField: Field?
    private enum Field { case time, distance, hr, pool, lengths, title, notes }

    init(group: GroupModel, now: @escaping () -> Date, plannedName: String?) {
        self.group = group
        self.now = now
        _date = State(initialValue: now())
        var draft = ManualSportDraft()
        if let plannedName {
            draft.select(PlannedActivity.kind(for: plannedName))
            draft.title = plannedName
        }
        _draft = State(initialValue: draft)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Button { choosing = true } label: {
                        HStack {
                            if draft.kind.isEmpty {
                                Label("Choose sport", systemImage: "magnifyingglass")
                            } else {
                                Label(PendingActivity.label(for: draft.kind), systemImage: PendingActivity.glyph(for: draft.kind))
                            }
                            Spacer()
                            Image(systemName: "chevron.right").font(.caption.weight(.semibold))
                                .foregroundStyle(Theme.muted)
                        }
                        .frame(minHeight: 44)
                    }
                    .accessibilityIdentifier("activity.type")
                } footer: {
                    Text("Saved in Très Fort. Members of your groups can see this activity.")
                }
                durationSection
                if draft.hasDistance { distanceSection }
                Section {
                    TextField("Title (optional)", text: $draft.title)
                        .textInputAutocapitalization(.sentences)
                        .focused($focusedField, equals: .title)
                        .accessibilityIdentifier("activity.title")
                    DatePicker("Start", selection: $date, in: dateRange, displayedComponents: [.date, .hourAndMinute])
                } footer: {
                    if draft.title.utf16.count > 200 { Text("Use 200 characters or fewer for the title.") }
                }
                Section {
                    Picker("Effort", selection: $draft.effort) {
                        Text("Optional").tag(nil as Int?)
                        ForEach(Array(EffortScale.range), id: \.self) { score in
                            Text("\(score) · \(EffortScale.label(score))").tag(Optional(score))
                        }
                    }
                    .accessibilityIdentifier("activity.effort")
                    LabeledContent("Average heart rate") {
                        TextField("bpm", text: $draft.heartRate)
                            .keyboardType(.numberPad)
                            .multilineTextAlignment(.trailing)
                            .focused($focusedField, equals: .hr)
                            .accessibilityLabel("Average heart rate in beats per minute")
                            .accessibilityIdentifier("activity.heartRate")
                    }
                } footer: {
                    if !draft.heartRateValid {
                        Text("Enter 20–250 bpm or leave it empty.")
                    } else {
                        Text("Your effort rating estimates training load when there’s no measured load.")
                    }
                }
                if let generation = group.copyGeneration, EnduranceEntry.kinds.contains(draft.kind) {
                    Section {
                        Toggle("Copy to intervals.icu", isOn: Binding(
                            get: { draft.copyGeneration == generation },
                            set: { draft.copyGeneration = $0 ? generation : nil }))
                            .accessibilityIdentifier("activity.copy")
                    } footer: {
                        Text("Send the activity and its measurements to intervals.icu. Notes stay in Très Fort.")
                    }
                }
                Section {
                    TextEditor(text: $draft.notes)
                        .focused($focusedField, equals: .notes)
                        .frame(minHeight: 80)
                        .accessibilityLabel("Notes")
                } header: {
                    Text("Notes")
                } footer: {
                    if draft.notes.utf16.count > 4000 { Text("Use 4,000 characters or fewer for notes.") }
                }
            }
            .disabled(saving || notice != nil)
            .selectsNumberOnFocus()
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle("Log activity")
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(isPresented: $choosing) {
                SportPicker(ordered: group.suggestedSports(), selected: draft.kind) { kind in
                    draft.select(kind)
                    choosing = false
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if saving {
                        ProgressView()
                    } else {
                        Button("Save") { save() }
                            .disabled(!draft.canSave || notice != nil)
                            .accessibilityIdentifier("activity.save")
                    }
                }
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("Done") { focusedField = nil }
                        .accessibilityIdentifier("activity.keyboardDone")
                }
            }
            .alert("Check activity", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
                Button("OK", role: .cancel) {}
            } message: { Text(failure ?? "") }
            .alert("Activity saved", isPresented: Binding(get: { notice != nil }, set: { _ in })) {
                Button("Done") { dismiss() }
            } message: { Text(notice ?? "") }
        }
        .interactiveDismissDisabled(saving)
        .tint(Theme.accent)
    }

    private var durationSection: some View {
        Section {
            LabeledContent("Time") {
                TextField("Minutes or mm:ss", text: $draft.time)
                    .keyboardType(.numbersAndPunctuation)
                    .multilineTextAlignment(.trailing)
                    .focused($focusedField, equals: .time)
                    .accessibilityLabel("Duration in minutes, minutes and seconds, or hours, minutes and seconds")
                    .accessibilityIdentifier(draft.hasDistance ? "activity.time" : "activity.minutes")
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(PendingActivity.minuteChoices, id: \.self) { choice in
                        let on = draft.seconds == choice * 60
                        Button("\(choice)") {
                            focusedField = nil
                            draft.time = "\(choice)"
                        }
                        .font(Theme.mono(14, .bold))
                        .foregroundStyle(on ? Theme.onAccent : Theme.text)
                        .frame(minWidth: 48, minHeight: 44)
                        .background(on ? Theme.accent : Theme.surface2, in: Capsule())
                        .contentShape(Capsule())
                        .buttonStyle(.plain)
                        .accessibilityLabel("\(choice) minutes")
                        .accessibilityAddTraits(on ? [.isSelected] : [])
                        .accessibilityIdentifier("activity.minutes.\(choice)")
                    }
                }
            }
        } header: {
            Text("Duration")
        } footer: {
            Text(draft.seconds == nil ? "Enter a duration up to 24 hours, as minutes, mm:ss or h:mm:ss."
                 : "Minutes, mm:ss or h:mm:ss")
        }
    }

    private var distanceSection: some View {
        Section {
            if draft.kind == "swim" {
                Picker("Water", selection: $draft.swimLocation) {
                    Text("Not set").tag("")
                    Text("Pool").tag("pool")
                    Text("Open water").tag("open_water")
                }
                .accessibilityIdentifier("activity.water")
            }
            if draft.pool {
                LabeledContent("Pool length") {
                    distanceInput(text: $draft.poolLength, field: .pool)
                }
                LabeledContent("Lengths") {
                    TextField("Optional", text: $draft.lengths)
                        .keyboardType(.numberPad)
                        .multilineTextAlignment(.trailing)
                        .focused($focusedField, equals: .lengths)
                        .accessibilityIdentifier("activity.lengths")
                }
            }
            if !draft.countLengths {
                LabeledContent("Distance") {
                    distanceInput(text: $draft.distance, field: .distance)
                }
            } else if draft.distanceError == nil, let meters = draft.meters {
                LabeledContent("Distance", value: "\((meters / draft.unit.meters).formatted(.number.precision(.fractionLength(0...2)))) \(draft.unit.rawValue)")
            }
            if draft.permitsIndoor {
                Toggle(draft.kind == "ride" ? "Indoor trainer" : "Treadmill", isOn: $draft.indoor)
            }
        } footer: {
            if let error = draft.distanceError {
                Text(error)
            } else if let seconds = draft.seconds, let meters = draft.meters,
                      ["run", "walk", "hike", "ride", "swim"].contains(draft.kind),
                      let pace = EnduranceEntry.paceLabel(seconds: seconds, meters: meters, unit: draft.unit, kind: draft.kind) {
                Text(pace).accessibilityIdentifier("activity.pace")
            } else if draft.pool {
                Text("Enter pool length and lengths to calculate distance, or enter total distance.")
            }
        }
    }

    private func distanceInput(text: Binding<String>, field: Field) -> some View {
        HStack(spacing: 8) {
            TextField("Optional", text: text)
                .keyboardType(.decimalPad)
                .multilineTextAlignment(.trailing)
                .focused($focusedField, equals: field)
                .accessibilityIdentifier(field == .pool ? "activity.poolLength" : "activity.distance")
            Picker("Unit", selection: $draft.unit) {
                ForEach(EnduranceEntry.DistanceUnit.choices(for: draft.kind)) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            .fixedSize()
            .accessibilityIdentifier(field == .pool ? "activity.poolUnit" : "activity.distanceUnit")
        }
    }

    private var dateRange: ClosedRange<Date> {
        let now = now()
        let past = Calendar(identifier: .gregorian).date(byAdding: .day, value: -7, to: now) ?? now
        return past...now
    }

    private func save() {
        // Date and start are the member's civil time, even after a time zone change.
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = .current
        f.dateFormat = "yyyy-MM-dd"
        let day = f.string(from: date)
        f.dateFormat = "HH:mm"
        guard !saving, notice == nil,
              let entry = draft.pending(id: entryID, date: day, start: f.string(from: date),
                                        loggedAt: Int(now().timeIntervalSince1970 * 1000),
                                        connectedGeneration: group.copyGeneration) else { return }
        saving = true
        focusedField = nil
        Task {
            switch await group.logSport(entry) {
            case .saved(let message):
                if let message { notice = message } else { dismiss() }
            case .pending:
                notice = "Saved on this iPhone. Très Fort will sync this activity when you’re back online."
            case .rejected(let message):
                failure = message
            }
            saving = false
        }
    }
}

private struct SportPicker: View {
    let ordered: [String]
    let selected: String
    let choose: (String) -> Void
    @State private var query = ""

    var body: some View {
        let kinds = ManualSportChoices.ordered(recent: ordered, planned: [], query: query)
        List(kinds, id: \.self) { kind in
            Button { choose(kind) } label: {
                HStack {
                    Label(PendingActivity.label(for: kind), systemImage: PendingActivity.glyph(for: kind))
                    Spacer()
                    if selected == kind { Image(systemName: "checkmark").foregroundStyle(Theme.accent) }
                }
                .foregroundStyle(Theme.text)
                .frame(minHeight: 44)
            }
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search sports")
        .overlay { if kinds.isEmpty { ContentUnavailableView.search(text: query) } }
        .navigationTitle("Choose sport")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct ActivityReplayNotice: ViewModifier {
    @ObservedObject var group: GroupModel
    func body(content: Content) -> some View {
        content.alert("Activity sync", isPresented: Binding(
            get: { group.replayNotice != nil },
            set: { if !$0 { group.replayNotice = nil } })) {
                Button("OK", role: .cancel) {}
            } message: { Text(group.replayNotice ?? "") }
    }
}

struct ManualSportDeleteButton: View {
    let delete: () async -> String?
    @State private var confirming = false
    @State private var deleting = false
    @State private var error: String?

    var body: some View {
        Button { confirming = true } label: {
            Image(systemName: "trash")
                .foregroundStyle(Theme.danger)
                .frame(minWidth: 44, minHeight: 44)
        }
        .disabled(deleting)
        .accessibilityLabel("Delete activity")
        .accessibilityIdentifier("activity.deleteManual")
        .alert("Delete this activity?", isPresented: $confirming) {
            Button("Delete", role: .destructive) {
                deleting = true
                Task { error = await delete(); deleting = false }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This removes the entry from Très Fort. Any copy sent to intervals.icu stays there.")
        }
        .alert("Activity deletion", isPresented: Binding(
            get: { error != nil }, set: { if !$0 { error = nil } })) {
                Button("OK", role: .cancel) {}
            } message: { Text(error ?? "") }
    }
}
