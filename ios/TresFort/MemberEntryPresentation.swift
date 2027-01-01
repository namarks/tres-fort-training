import SwiftUI

/// Consume navigation at the sheet's dismissal boundary. Keep the original
/// intent and epoch until that callback, including interactive dismissals.
struct MemberEntryPresentation: ViewModifier {
    @ObservedObject var auth: AuthModel
    @ObservedObject var sync: SyncModel
    @ObservedObject var groupModel: GroupModel
    @ObservedObject var health: HealthKitSyncModel
    @ObservedObject var stationLink: StationLinkController
    /// Sheets here sit outside the tabs' environment, so this one is handed on.
    let buddies: BuddyModel
    var onBuddyInvite: () -> Void
    var onJoined: () -> Void
    var onCoach: () -> Void
    var onWorkout: () -> Void
    /// True while another sheet (Profile) is up or still closing. Entries
    /// wait, since only one sheet shows at a time, then present once it has
    /// closed.
    var isBlocked = false

    private struct Presentation: Identifiable {
        let intent: MemberEntryIntent
        let epoch: UInt64
        var id: UUID { intent.id }
    }
    @State private var presented: Presentation?
    @State private var sheet: Presentation?
    @State private var startingWorkout = false

    func body(content: Content) -> some View {
        content
            .task(id: auth.nextEntryIntent?.id) { presentNext() }
            .onChange(of: auth.pendingEntryIntents) { _, _ in presentNext() }
            .onChange(of: isBlocked) { _, blocked in if !blocked { presentNext() } }
            .sheet(item: $sheet, onDismiss: finishPresented) { presentation in
                if auth.isReviewAccount && presentation.intent.destination.requiresPersonalAccount {
                    ContentUnavailableView("Personal sign-in required", systemImage: "person.crop.circle",
                        description: Text("Sign out in Profile > Account and use Sign in with Apple for personal connections and groups."))
                } else {
                    switch presentation.intent.destination {
                    case let .invite(code):
                        JoinInviteConfirmSheet(groupModel: groupModel, code: code) {
                            guard auth.isCurrentFeatureSession(
                                accountID: presentation.intent.accountID, epoch: presentation.epoch) else { return }
                            onJoined()
                        }
                    case let .buddyInvite(code):
                        BuddySharingView(editor: .invite, invited: code)
                            .environmentObject(buddies)
                    case .coach:
                        NavigationStack {
                            CoachConnectView(groupModel: groupModel, onHandoff: { sheet = nil })
                                .toolbar {
                                    ToolbarItem(placement: .cancellationAction) {
                                        Button("Done") { sheet = nil }
                                    }
                                }
                        }
                    case let .coachApproval(request):
                        CoachApprovalView(auth: auth, requestID: request,
                            accountName: groupModel.me?.display_name ?? "Your signed-in Très Fort account") { sheet = nil }
                    case .ipadDisplay:
                        StationPhoneSetupView(auth: auth, link: stationLink) {
                            onWorkout()
                            sheet = nil
                        }
                    case .workouts:
                        CreateWorkoutView(sync: sync)
                    case .setup:
                        FirstRunSetupView(sync: sync, groupModel: groupModel, health: health, auth: auth) {
                            sheet = nil
                        }
                    case let .workout(id):
                        MemberWorkoutEntryView(sync: sync, workoutID: id) { id in
                            startWorkout(id, from: presentation)
                        }
                        .disabled(startingWorkout)
                    case let .workoutRecord(link):
                        MemberWorkoutRecordEntryView(auth: auth, sync: sync, link: link)
                    }
                }
            }
    }

    private func startWorkout(_ id: String, from presentation: Presentation) {
        guard !startingWorkout,
              auth.isCurrentFeatureSession(accountID: presentation.intent.accountID, epoch: presentation.epoch),
              sync.workout(id: id) != nil else { return }
        startingWorkout = true
        Task { @MainActor in
            await RestCue.requestNotificationPermissionIfNeeded()
            defer { startingWorkout = false }
            guard !Task.isCancelled,
                  auth.isCurrentFeatureSession(accountID: presentation.intent.accountID, epoch: presentation.epoch),
                  sheet?.id == presentation.id, sync.workout(id: id) != nil else { return }
            onWorkout()
            if sync.hasResumableWorkout && sync.resumableCheckpoint?.selectedDayID == id { sync.resumeWorkout() }
            else { sync.startOverride(dayID: id) }
            sheet = nil
        }
    }

    private func finishPresented() {
        guard let presentation = presented else { return }
        auth.finishEntry(presentation.intent, epoch: presentation.epoch)
        presented = nil
        presentNext()
    }

    private func presentNext() {
        if let presentation = presented {
            // A copied link can return while setup is still open. Consume that
            // setup at dismissal, then present the account-bound approval.
            if presentation.intent.destination == .coach,
               auth.isCurrentFeatureSession(accountID: presentation.intent.accountID, epoch: presentation.epoch),
               hasCoachApproval(for: presentation.intent.accountID) {
                sheet = nil
            }
            return
        }
        guard !isBlocked, sheet == nil, let intent = auth.nextEntryIntent else { return }
        // Also handle a cold launch with setup persisted ahead of the return.
        if intent.destination == .coach, hasCoachApproval(for: intent.accountID) {
            guard auth.finishEntry(intent, epoch: auth.featureSessionEpoch) else { return }
            presentNext()
            return
        }
        presented = Presentation(intent: intent, epoch: auth.featureSessionEpoch)
        if case .buddyInvite = intent.destination { onBuddyInvite() }
        if intent.destination == .coach { onCoach() }
        if intent.destination == .ipadDisplay { onWorkout() }
        sheet = presented
    }

    private func hasCoachApproval(for accountID: String?) -> Bool {
        guard let accountID, accountID == auth.userID else { return false }
        return auth.pendingEntryIntents.contains { intent in
            if case .coachApproval = intent.destination { return intent.accountID == accountID }
            return false
        }
    }
}

/// A browser handoff revalidates the signed-in account and fetches before
/// opening correction. It never substitutes a cached date or another session.
private struct MemberWorkoutRecordEntryView: View {
    @ObservedObject var auth: AuthModel
    @ObservedObject var sync: SyncModel
    let link: WorkoutRecordLink
    @Environment(\.dismiss) private var dismiss
    @State private var loaded = false
    @State private var loading = true

    var body: some View {
        NavigationStack {
            Group {
                if auth.userID != link.accountID {
                    ContentUnavailableView("Use the same account", systemImage: "person.crop.circle",
                        description: Text("This link belongs to the account open in your browser. Sign in to that account in Profile, then open the link again."))
                        .accessibilityIdentifier("history.record.accountMismatch")
                } else if loaded {
                    WorkoutRecordView(sync: sync, sessionID: link.sessionID,
                        focusedSetID: link.setID, expectedAttempt: link.attempt)
                } else {
                    VStack(spacing: 16) {
                        if loading {
                            ProgressView("Loading your workout record…")
                        } else {
                            Text("Couldn’t load this workout record.").font(.headline)
                            Text("Connect to the internet and try again.").foregroundStyle(Theme.muted)
                            Button("Try again") { Task { await load() } }
                                .buttonStyle(WorkoutPrimaryButtonStyle())
                                .accessibilityIdentifier("history.record.retry")
                        }
                    }
                    .padding(24).frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .background(Theme.background).foregroundStyle(Theme.text)
            .navigationTitle("Workout record")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
        }
        .task { await load() }
    }

    private func load() async {
        guard auth.userID == link.accountID, auth.featureJWT != nil else { return }
        let epoch = auth.featureSessionEpoch
        loading = true
        await sync.loadAfterMutation()
        guard !Task.isCancelled,
              auth.isCurrentFeatureSession(accountID: link.accountID, epoch: epoch) else { return }
        loaded = sync.hasVerifiedPlanState && !sync.isUsingCachedState && sync.loadError == nil
        loading = false
    }
}

/// Load after the acknowledged creation rather than showing a cached library
/// from before setup. An unavailable or deleted identity never selects another
/// workout, and a failed pull offers retry before enabling Start.
private struct MemberWorkoutEntryView: View {
    @ObservedObject var sync: SyncModel
    let workoutID: String
    let onStart: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var loaded = false
    @State private var loading = true

    var body: some View {
        Group {
            if loaded {
                WorkoutDetailsView(sync: sync, workoutID: workoutID, onStart: onStart)
            } else {
                NavigationStack {
                    VStack(spacing: 16) {
                        if loading {
                            ProgressView("Loading your workout…")
                        } else {
                            Text("Couldn’t load your saved workout.").font(.headline)
                            Text("Your workout is saved. Try again when connected.")
                                .foregroundStyle(Theme.muted)
                            Button("Try again") { Task { await load() } }
                                .buttonStyle(WorkoutPrimaryButtonStyle())
                                .accessibilityIdentifier("memberWorkout.retry")
                        }
                    }
                    .padding(24)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Theme.background)
                    .foregroundStyle(Theme.text)
                    .navigationTitle("Your workout")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
                }
            }
        }
        .task { await load() }
    }

    private func load() async {
        loading = true
        await sync.loadAfterMutation()
        guard !Task.isCancelled else { return }
        loaded = sync.hasVerifiedPlanState && !sync.isUsingCachedState && sync.loadError == nil
        loading = false
    }
}
