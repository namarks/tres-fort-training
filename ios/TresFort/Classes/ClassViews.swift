import SwiftUI
import UIKit

/// Today's studio classes (classes-on-the-plan P0): the ones that just
/// ended and wait on Went or Missed, today's, and the coming week's. They
/// come from the member's calendar, so there is nothing to start; a row's
/// menu takes a class off the plan. Shows nothing until the member has
/// classes.
struct TodayClassesSection: View {
    @ObservedObject var model: ClassesModel
    let today: String
    @State private var removing: PlannedClass?

    private var awaiting: [PlannedClass] { model.awaitingAnswer() }
    private var todays: [PlannedClass] {
        let asked = Set(awaiting.map(\.id))
        return model.classes(on: today).filter { !asked.contains($0.id) }
    }
    private var upcoming: [PlannedClass] { model.comingUp() }

    var body: some View {
        if !awaiting.isEmpty || !todays.isEmpty || !upcoming.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                TodaySectionLabel(text: "CLASSES").padding(.bottom, 6)
                ForEach(awaiting) { item in askRow(item) }
                ForEach(todays) { item in classRow(item) }
                if !upcoming.isEmpty {
                    TodaySectionLabel(text: "COMING UP").padding(.top, 14).padding(.bottom, 4)
                    ForEach(upcoming) { item in upcomingRow(item) }
                }
                if let error = model.errorMessage {
                    Text(error).font(.footnote).foregroundStyle(Theme.danger).padding(.top, 6)
                }
            }
            .todayPlainCard()
            .confirmationDialog("Take this class off your plan?", isPresented: Binding(
                get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible,
                presenting: removing) { item in
                Button("Remove \(item.title)", role: .destructive) { Task { await model.remove(item) } }
            } message: { _ in
                Text("It stays in your calendar. Très Fort won’t add it again.")
            }
        }
    }

    private func dayWord(_ item: PlannedClass) -> String {
        if item.date == today { return "earlier today" }
        guard let day = CalendarProjection.date(from: item.date) else { return item.date }
        let yesterday = Calendar.current.date(byAdding: .day, value: -1,
                                              to: CalendarProjection.date(from: today) ?? Date())
        if let yesterday, CalendarProjection.dateString(yesterday) == item.date {
            return (item.minutes ?? 0) >= 17 * 60 ? "last night" : "yesterday"
        }
        return day.formatted(.dateTime.weekday(.wide))
    }

    private func glyph(_ item: PlannedClass) -> some View {
        Image(systemName: item.glyph).font(.title3).foregroundStyle(Theme.muted)
            .frame(width: 28).accessibilityHidden(true)
    }

    private func askRow(_ item: PlannedClass) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                glyph(item)
                VStack(alignment: .leading, spacing: 1) {
                    Text("\(item.title), \(dayWord(item))").font(.headline).foregroundStyle(Theme.text)
                    Text("Did you go?").font(.footnote).foregroundStyle(Theme.muted)
                }
            }
            HStack(spacing: 8) {
                Button("Went") { Task { await model.mark(item, attendance: "went") } }
                    .buttonStyle(.bordered).tint(Theme.accent)
                    .accessibilityIdentifier("today.class.went.\(item.id)")
                Button("Missed") { Task { await model.mark(item, attendance: "missed") } }
                    .buttonStyle(.bordered).tint(Theme.muted)
                    .accessibilityIdentifier("today.class.missed.\(item.id)")
            }
            .padding(.leading, 38)
        }
        .padding(.vertical, 8)
        .contextMenu { removeButton(item) }
    }

    private func classRow(_ item: PlannedClass) -> some View {
        HStack(spacing: 10) {
            if item.attendance == "went" {
                Image(systemName: "checkmark.circle.fill").font(.title3).foregroundStyle(Theme.done)
                    .frame(width: 28).accessibilityHidden(true)
            } else {
                glyph(item)
            }
            VStack(alignment: .leading, spacing: 1) {
                Text(item.title).font(.headline).foregroundStyle(Theme.text).lineLimit(1)
                Text(rowDetail(item)).font(.footnote.monospacedDigit()).foregroundStyle(Theme.muted).lineLimit(2)
                if item.source == "calendar" {
                    Text("From your calendar").font(.caption).foregroundStyle(Theme.muted)
                }
            }
            .accessibilityElement(children: .combine)
            Spacer(minLength: 8)
            Menu {
                if item.attendance != nil {
                    Button("Clear went or missed") { Task { await model.mark(item, attendance: nil) } }
                }
                removeButton(item)
            } label: {
                Image(systemName: "ellipsis").foregroundStyle(Theme.muted)
                    .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("More for \(item.title)")
            .accessibilityIdentifier("today.class.more.\(item.id)")
        }
        .frame(minHeight: 44)
        .padding(.vertical, 4)
    }

    private func rowDetail(_ item: PlannedClass) -> String {
        switch item.attendance {
        case "went": return "Went · " + item.detail()
        case "missed": return "Missed · " + item.detail()
        default: return item.detail()
        }
    }

    private func upcomingRow(_ item: PlannedClass) -> some View {
        let day = CalendarProjection.date(from: item.date)?.formatted(.dateTime.weekday(.abbreviated)) ?? item.date
        let time = item.minutes.map { ScheduleTimes.display($0) } ?? ""
        return HStack(spacing: 10) {
            glyph(item)
            Text(item.title).font(.subheadline).foregroundStyle(Theme.text).lineLimit(1)
            Spacer(minLength: 8)
            Text("\(day) \(time)").font(.footnote.monospacedDigit()).foregroundStyle(Theme.muted)
        }
        .frame(minHeight: 36)
        .contextMenu { removeButton(item) }
    }

    @ViewBuilder private func removeButton(_ item: PlannedClass) -> some View {
        Button("Remove from plan", role: .destructive) { removing = item }
    }
}

/// Profile → Classes from your calendar: the one-time setup. The member
/// allows Calendar, sees the classes found in the coming weeks grouped by
/// studio or calendar, and picks the sources; from then on matching events
/// are added on their own.
struct ClassSetupView: View {
    @ObservedObject var model: ClassesModel
    @Environment(\.openURL) private var openURL
    @State private var authorized = false
    @State private var denied = false
    @State private var candidates: [ClassMatching.Candidate] = []
    @State private var chosen = ClassSources()
    @State private var saving = false
    @State private var saved = false

    var body: some View {
        Form {
            Section {
                Text("Book in your studio’s app as usual. When the class lands in your iPhone’s calendar, Très Fort adds it to your plan, moves it when it moves and removes it when it’s cancelled.")
                    .font(.subheadline).foregroundStyle(Theme.text)
            }
            if !authorized && (model.isSetUp || model.sources.pendingClear) {
                // Turning classes off needs no Calendar access: it clears
                // this phone's classes on the server.
                Section {
                    stopButton
                }
            }
            if !authorized {
                Section {
                    if denied {
                        Text("Calendar access is off for Très Fort. Turn on Full Access in Settings to add your classes.")
                            .foregroundStyle(Theme.text)
                        Button("Open Settings") {
                            if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                        }
                    } else {
                        Button("Allow Calendar access") {
                            Task {
                                authorized = await model.calendar.requestAccess()
                                denied = !authorized
                                reload()
                            }
                        }
                        .accessibilityIdentifier("classes.allowCalendar")
                    }
                } footer: {
                    Text("Très Fort reads your calendar on this iPhone to find classes. Only the classes you choose are saved to your plan.")
                }
            } else {
                Section {
                    if candidates.isEmpty {
                        Text("No classes found in the next 8 weeks. Turn on class words below, or book a class and come back.")
                            .font(.subheadline).foregroundStyle(Theme.muted)
                    }
                    ForEach(candidates) { candidate in
                        Toggle(isOn: binding(candidate.id)) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(candidate.name)
                                Text(candidate.wholeCalendar
                                     ? "Every event in this calendar · \(candidate.count) · \(candidate.example)"
                                     : "\(candidate.count) \(candidate.count == 1 ? "class" : "classes") · \(candidate.example)")
                                    .font(.footnote).foregroundStyle(Theme.muted).lineLimit(1)
                            }
                        }
                        .accessibilityIdentifier("classes.source.\(candidate.id)")
                    }
                } header: {
                    Text("Found in your calendar")
                }
                Section {
                    Toggle(isOn: $chosen.classWords) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Other class words")
                            Text("Yoga, pilates, barre, spin and similar, from any calendar")
                                .font(.footnote).foregroundStyle(Theme.muted)
                        }
                    }
                    .accessibilityIdentifier("classes.classWords")
                } footer: {
                    Text("Matching happens on this iPhone. Only matched classes leave it: name, studio, time and length.")
                }
                Section {
                    Button {
                        Task {
                            saving = true
                            await model.save(chosen)
                            saving = false
                            saved = model.errorMessage == nil
                        }
                    } label: {
                        Text(model.isSetUp ? "Save" : "Add my classes automatically")
                            .frame(maxWidth: .infinity)
                    }
                    .disabled(saving || (chosen.isEmpty && !model.isSetUp))
                    .accessibilityIdentifier("classes.save")
                    if saved {
                        let count = model.preview(chosen).count
                        Text(chosen.isEmpty ? "Classes from your calendar are off."
                             : "\(count) \(count == 1 ? "class is" : "classes are") on your plan.")
                            .font(.footnote).foregroundStyle(Theme.muted)
                    }
                    if let error = model.errorMessage {
                        Text(error).font(.footnote).foregroundStyle(Theme.danger)
                    }
                    if model.isSetUp {
                        stopButton
                    }
                }
            }
        }
        .navigationTitle("Classes from your calendar")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            authorized = model.calendar.isAuthorized
            denied = model.calendar.isDenied
            chosen = model.sources
            reload()
        }
    }

    private var stopButton: some View {
        Button("Stop adding classes", role: .destructive) {
            chosen = ClassSources()
            Task {
                saving = true
                await model.save(chosen)
                saving = false
                saved = model.errorMessage == nil
            }
        }
        .disabled(saving || (!model.isSetUp && !model.sources.pendingClear))
        .accessibilityIdentifier("classes.stop")
    }

    private func reload() {
        guard authorized else { return }
        candidates = model.candidates()
        // A source saved earlier stays listed even with no class this month.
        for id in chosen.enabled where !candidates.contains(where: { $0.id == id }) {
            let name = id.hasPrefix("studio:") ? String(id.dropFirst("studio:".count)).capitalized : "A calendar"
            candidates.append(ClassMatching.Candidate(id: id, name: name, count: 0, example: "Nothing booked yet",
                                                      looksLikeClasses: true, wholeCalendar: id.hasPrefix("calendar:")))
        }
    }

    private func binding(_ id: String) -> Binding<Bool> {
        Binding(get: { chosen.enabled.contains(id) },
                set: { on in if on { chosen.enabled.insert(id) } else { chosen.enabled.remove(id) } })
    }
}
