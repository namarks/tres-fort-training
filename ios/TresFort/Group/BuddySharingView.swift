import SwiftUI

enum BuddyEditor: Identifiable {
    case invite
    case edit(BuddyPair)

    var id: String {
        switch self {
        case .invite: return "invite"
        case .edit(let pair): return pair.id
        }
    }

    var title: String {
        switch self {
        case .invite: return "Ask a buddy"
        case .edit: return "Sharing"
        }
    }
}

/// Keep the settings originally reviewed as the write precondition. A
/// refresh from another device must never silently restore a sharing choice.
struct BuddySharingView: View {
    @EnvironmentObject private var buddies: BuddyModel
    @Environment(\.dismiss) private var dismiss
    let editor: BuddyEditor
    @State private var selection: String?
    @State private var settings: BuddySettings

    init(editor: BuddyEditor) {
        self.editor = editor
        switch editor {
        case .invite: _settings = State(initialValue: BuddySettings())
        case .edit(let pair): _settings = State(initialValue: pair.settings)
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                if buddies.error != nil || buddies.isSaving {
                    BuddyActionStatus(onRetrySuccess: { dismiss() })
                }
                if !buddies.isStale {
                    switch editor {
                    case .invite:
                        if buddies.state.pairs.filter({ $0.role == .member }).count >= 3 {
                            Text("You already have three buddies or pending requests.")
                        } else if let person = buddies.state.candidates.first(where: { $0.id == selection }) {
                            Section("Ask to be your buddy") {
                                BuddyPerson(name: person.name, detail: person.groups.joined(separator: " · "))
                                Button("Choose someone else") { selection = nil }
                            }
                            choices(name: person.name, invite: true,
                                    action: .request(buddyID: person.id, settings: settings))
                        } else {
                            candidates
                        }
                    case .edit(let original):
                        if let current = buddies.state.pairs.first(where: { $0.id == original.id }),
                           current.role == .member, current.status == .active, current.settings == original.settings {
                            choices(name: current.name, invite: false, action: .settings(
                                pairID: original.id, expected: original.settings, settings: settings))
                        } else {
                            Text("This pairing has changed. Close and reopen it to review the latest sharing choices.")
                        }
                    }
                }
            }
            .disabled(buddies.isSaving)
            .navigationTitle(editor.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }.disabled(buddies.isSaving)
                }
            }
            .interactiveDismissDisabled(buddies.isSaving)
        }
    }

    private var candidates: some View {
        Section("Choose a group member") {
            if buddies.state.candidates.isEmpty {
                Text("No one is available to ask right now. You can ask someone who shares a private group with you.")
                    .font(.subheadline).foregroundStyle(Theme.muted)
            }
            ForEach(buddies.state.candidates) { person in
                Button {
                    settings = BuddySettings()
                    selection = person.id
                } label: {
                    HStack(spacing: 12) {
                        BuddyPerson(name: person.name, detail: person.groups.joined(separator: " · "))
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right").font(.caption.weight(.bold))
                    }
                    .frame(minHeight: 44)
                }
                .accessibilityIdentifier("buddies.choose.\(person.id)")
            }
        }
    }

    @ViewBuilder private func choices(name: String, invite: Bool, action: BuddyAction) -> some View {
        Section {
            Toggle("Include workout names", isOn: $settings.names)
                .accessibilityIdentifier("buddies.names")
        } header: {
            Text("What \(name) sees")
        } footer: {
            Text(invite
                 ? "If they accept, they’ll see your planned workout status and weekly count. Leaving the group won’t end the pairing. Either of you can end it in Buddies."
                 : "They can see your planned workout status and weekly count. Routes, heart rate, weights and load stay private.")
        }

        Section {
            Toggle("I miss a planned workout", isOn: $settings.missed)
                .accessibilityIdentifier("buddies.missed")
            Toggle("I have a workout after a miss", isOn: $settings.upcoming)
                .accessibilityIdentifier("buddies.upcoming")
            if settings.missed || settings.upcoming {
                Picker("Next day, my time", selection: $settings.hour) {
                    ForEach(0..<24, id: \.self) { hour in
                        Text(ScheduleTimes.display(hour * 60)).tag(hour)
                    }
                }
                .accessibilityIdentifier("buddies.hour")
            }
            Toggle("I finish a workout", isOn: $settings.finished)
                .accessibilityIdentifier("buddies.finished")
        } header: {
            Text("Tell \(name) when")
        } footer: {
            Text("If \(name) sends you a push, they’ll hear when you finish that day even with finish alerts off.")
        }

        Button(invite ? "Send request" : "Save sharing") {
            Task {
                if await buddies.pairFromScreen(action) { dismiss() }
            }
        }
        .buttonStyle(WorkoutPrimaryButtonStyle())
        .disabled(!buddies.canSend)
        .accessibilityIdentifier(invite ? "buddies.sendRequest" : "buddies.saveSharing")
        .listRowInsets(EdgeInsets())
        .listRowBackground(Theme.bg)
    }
}
