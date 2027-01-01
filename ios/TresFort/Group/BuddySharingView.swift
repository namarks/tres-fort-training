import SwiftUI

enum BuddyEditor: Identifiable {
    case invite
    case review(BuddyPair)
    case edit(BuddyPair)

    var id: String {
        switch self {
        case .invite: return "invite"
        case .review(let pair), .edit(let pair): return pair.id
        }
    }

    var title: String {
        switch self {
        case .invite: return "Add a buddy"
        case .review: return "Review request"
        case .edit: return "Sharing"
        }
    }
}

struct BuddySharingView: View {
    @EnvironmentObject private var buddies: BuddyModel
    @Environment(\.dismiss) private var dismiss
    let editor: BuddyEditor
    /// The code from a friend's link. It's looked up as the screen opens, and
    /// nothing is sent until the member reviews it and sends a request.
    let invited: String?
    @State private var settings = BuddySettings()
    @State private var code = ""
    @State private var preview: Preview?
    @FocusState private var enteringCode: Bool

    private struct Preview {
        let code: String
        let name: String
    }

    init(editor: BuddyEditor, invited: String? = nil) {
        self.editor = editor
        self.invited = invited
        _code = State(initialValue: invited ?? "")
        // A direct request carries the other person's settings. Never use
        // them to choose what the recipient will share in return.
        if case .edit(let pair) = editor { _settings = State(initialValue: pair.settings) }
    }

    var body: some View {
        NavigationStack {
            Form {
                if buddies.error != nil || buddies.isSaving || buddies.isStale {
                    BuddyActionStatus { action in
                        switch action {
                        case .invite, .revokeInvite: break
                        default: dismiss()
                        }
                    }
                }
                if !buddies.isStale {
                    switch editor {
                    case .invite:
                        if let preview, preview.code == BuddyInvite.normalized(code), buddies.state.hasRoomForBuddy {
                            Section {
                                BuddyPerson(name: preview.name, detail: "Your friend will review your request.")
                                Button("Use a different invite") { code = "" }
                            }
                            choices(name: preview.name, action: .connect(code: preview.code, settings: settings),
                                    label: "Send request", identifier: "buddies.sendRequest")
                        } else if let invited, code == invited {
                            opening(invited)
                        } else {
                            addBuddy
                        }
                    case .review(let pair):
                        if pair.connectionID != nil, pair.role == .buddy, pair.status == .pending, unchanged(pair) {
                            Section {
                                BuddyPerson(name: pair.name, detail: pair.settings.names
                                            ? "Will share workout status and names"
                                            : "Will share workout status only")
                            }
                            choices(name: pair.name, action: .confirm(pairID: pair.id, settings: settings),
                                    label: "Accept and share", identifier: "buddies.confirm")
                        } else {
                            changed
                        }
                    case .edit(let pair):
                        if pair.role == .member, pair.status == .active, unchanged(pair) {
                            choices(name: pair.name, action: .settings(
                                pairID: pair.id, expected: pair.settings, settings: settings),
                                label: "Save sharing", identifier: "buddies.saveSharing")
                            Section {
                                BuddyEndButton(pair: pair, didEnd: { dismiss() })
                            }
                        } else {
                            changed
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
            .onChange(of: code) { _, _ in
                preview = nil
                buddies.clearPreview()
            }
            .onChange(of: buddies.isStale) { _, stale in
                if stale {
                    // A friend's invite is looked up again after the reload.
                    code = invited ?? ""
                    preview = nil
                    buddies.clearPreview()
                }
            }
            .task(id: buddies.canSend) { await openInvite() }
            .onDisappear { buddies.clearPreview() }
        }
    }

    // Keep the original settings as the write precondition. A refresh must
    // never silently restore a sharing choice changed on another device.
    private func unchanged(_ pair: BuddyPair) -> Bool {
        buddies.state.pairs.contains {
            $0.id == pair.id && $0.connectionID == pair.connectionID && $0.status == pair.status
                && $0.role == pair.role && $0.name == pair.name && $0.settings == pair.settings
        }
    }

    private var changed: some View {
        Text("This connection has changed. Close and reopen it to review the latest details.")
    }

    private func isOwn(_ code: String) -> Bool { buddies.state.invite?.code == code }

    /// A friend's link, before its name is known or when it can't be used.
    @ViewBuilder private func opening(_ invited: String) -> some View {
        Section {
            if isOwn(invited) {
                Text("This is your own invite. Send the link to a friend.")
                    .accessibilityIdentifier("buddies.ownInvite")
                Button("View invite link") { code = "" }
            } else if !buddies.state.hasRoomForBuddy {
                Text("You can have up to three buddies, including pending requests.")
            } else if let error = buddies.previewError {
                Text(error).accessibilityIdentifier("buddies.inviteProblem")
                Button("Try again", action: checkCode).disabled(!buddies.canSend)
                Button("Use a different invite") { code = "" }
            } else {
                ProgressView("Opening your invite…")
            }
        }
    }

    private func openInvite() async {
        guard let invited, code == invited, preview == nil else { return }
        // A cold launch can show this before the tabs have read buddies.
        if buddies.isStale, !buddies.isLoading, !buddies.refreshFailed { await buddies.refresh() }
        guard !Task.isCancelled, !isOwn(invited), buddies.state.hasRoomForBuddy, buddies.previewError == nil else { return }
        checkCode()
    }

    @ViewBuilder private var addBuddy: some View {
        Section {
            if let invite = buddies.state.invite {
                let expiry = Date(timeIntervalSince1970: Double(invite.expiresAt) / 1000)
                TimelineView(.explicit([Date.now, expiry].sorted())) { context in
                    if context.date < expiry {
                        VStack(alignment: .leading, spacing: 8) {
                            ShareLink(item: invite.link, subject: Text("Be my buddy on Très Fort"),
                                      message: Text("Be my workout buddy on Très Fort?")) {
                                Label("Send invite link", systemImage: "square.and.arrow.up").frame(minHeight: 44)
                            }
                            .accessibilityIdentifier("buddies.shareInvite")
                            Text("Expires \(expiry.formatted(date: .abbreviated, time: .shortened)). If the link won’t open, your friend can enter this code:")
                                .font(.footnote).foregroundStyle(Theme.muted)
                            Text(invite.formattedCode)
                                .font(.footnote.monospaced()).foregroundStyle(Theme.muted)
                                .textSelection(.enabled)
                        }
                    } else {
                        Text("This link has expired.")
                    }
                }
                Button("Turn off link", role: .destructive) {
                    Task { await buddies.send(.revokeInvite(inviteID: invite.id)) }
                }
                .disabled(!buddies.canSend || buddies.isPreviewing)
                .accessibilityIdentifier("buddies.revokeCode")
            } else if buddies.state.hasRoomForBuddy {
                Button {
                    Task { await buddies.send(.invite) }
                } label: {
                    Label("Create invite link", systemImage: "link").frame(minHeight: 44)
                }
                .disabled(!buddies.canSend || buddies.isPreviewing)
                .accessibilityIdentifier("buddies.createCode")
            }
        } header: {
            Text("Invite a friend")
        } footer: {
            Text("Send the link to one friend. They don’t need Très Fort yet. It works once and lasts 24 hours. They can see your name and send a request. You decide whether to accept.")
        }

        if buddies.state.hasRoomForBuddy {
            Section {
                HStack {
                    TextField("Paste a link or code", text: $code)
                        .font(.body.monospaced())
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .keyboardType(.asciiCapable)
                        .focused($enteringCode)
                        .submitLabel(.continue)
                        .onSubmit { checkCode() }
                        .accessibilityLabel("Invite link or code")
                        .accessibilityIdentifier("buddies.code")
                    PasteButton(payloadType: String.self) { strings in
                        if let value = strings.first { code = value }
                    }
                    .labelStyle(.iconOnly)
                }
                Button(action: checkCode) {
                    Label(buddies.isPreviewing ? "Checking…" : "Preview invite", systemImage: "person.crop.circle")
                        .frame(minHeight: 44)
                }
                .disabled(!buddies.canSend || buddies.isPreviewing || BuddyInvite.normalized(code) == nil)
                .accessibilityIdentifier("buddies.preview")
            } header: {
                Text("Got an invite?")
            } footer: {
                if let error = buddies.previewError {
                    Text(error).foregroundStyle(Theme.danger)
                } else {
                    Text("Check who it’s from before sending a request.")
                }
            }
        }
    }

    private func checkCode() {
        guard let input = BuddyInvite.normalized(code), buddies.canSend, !buddies.isPreviewing else { return }
        enteringCode = false
        Task {
            guard let name = await buddies.preview(code: input), BuddyInvite.normalized(code) == input else { return }
            settings = BuddySettings()
            preview = Preview(code: input, name: name)
        }
    }

    private var sharingSummary: String {
        let visible: String
        if case .edit = editor {
            visible = "They see your planned workout status and weekly count."
        } else {
            visible = "Once you both agree, you’ll see each other’s planned workout status and weekly counts."
        }
        return visible + " Apple Health and Health Connect workouts count only if you share those imports. Routes, heart rate, weights and load stay private."
    }

    @ViewBuilder private func choices(name: String, action: BuddyAction, label: String, identifier: String) -> some View {
        Section {
            Toggle("Include my workout names", isOn: $settings.names)
                .accessibilityIdentifier("buddies.names")
        } header: {
            Text("What \(name) sees")
        } footer: {
            Text(sharingSummary)
        }

        Section {
            Toggle("I miss a planned workout", isOn: $settings.missed)
                .accessibilityIdentifier("buddies.missed")
            Toggle("I have a workout after a miss", isOn: $settings.upcoming)
                .accessibilityIdentifier("buddies.upcoming")
            if settings.missed || settings.upcoming {
                Picker("Next day, my time", selection: $settings.hour) {
                    ForEach(settings.hourChoices, id: \.self) { hour in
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

        Button(label) {
            Task {
                if await buddies.pairFromScreen(action) { dismiss() }
            }
        }
        .buttonStyle(WorkoutPrimaryButtonStyle())
        .disabled(!buddies.canSend)
        .accessibilityIdentifier(identifier)
        .listRowInsets(EdgeInsets())
        .listRowBackground(Theme.bg)
    }
}

struct BuddyEndButton: View {
    @EnvironmentObject private var buddies: BuddyModel
    let pair: BuddyPair
    var didEnd: (() -> Void)?
    @State private var confirming = false

    var body: some View {
        Button("End pairing", role: .destructive) { confirming = true }
            .frame(minHeight: 44)
            .disabled(!buddies.canSend)
            .accessibilityLabel("End pairing with \(pair.name)")
            .accessibilityIdentifier("buddies.end.\(pair.id)")
            .confirmationDialog(prompt, isPresented: $confirming, titleVisibility: .visible) {
                Button("End pairing", role: .destructive) {
                    Task {
                        if await buddies.send(.end(pairID: pair.id)) { didEnd?() }
                    }
                }
                .accessibilityIdentifier("buddies.confirmEnd")
                Button("Cancel", role: .cancel) {}
            }
    }

    private var prompt: String {
        if pair.connectionID != nil { return "Stop all buddy updates between you and \(pair.name)?" }
        return pair.role == .member ? "Stop sharing your updates with \(pair.name)?" : "Stop supporting \(pair.name)?"
    }
}
