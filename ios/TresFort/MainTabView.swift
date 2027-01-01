import SwiftUI
import Combine
import StoreKit

/// One installed owner per account/feature identity. SwiftUI may recreate a
/// MainTabView value without installing new state; defer model construction
/// inside StateObject so those discarded values cannot subscribe to account
/// mutations, reserve sync tickets, or start connectivity monitors.
@MainActor
private final class MainTabModels: ObservableObject {
    let sync: SyncModel
    let group: GroupModel
    let buddies: BuddyModel
    let health: HealthKitSyncModel
    let runs: RunRecorderModel
    let connectivity: SetConnectivityMonitor
    let stationLink = StationLinkController()
    let agenda: TrainingAgendaPublisher
    let watchWorkout: WatchWorkoutPublisher
    /// Studio classes from the calendar (classes-on-the-plan P0). Kept out
    /// of App Store builds until the Calendar permission ships there.
    let classes: ClassesModel
    let reviewPrompt: ReviewPromptModel
    let now: () -> Date
    private var syncObservation: AnyCancellable?
    private var reviewPromptObservation: AnyCancellable?

    init(auth: AuthModel, defaults: LocalPersistence, now: @escaping () -> Date,
         weightReader: (any BodyWeightReading)?) {
        self.now = now
        let sync = SyncModel(
            auth: auth, defaults: defaults, now: now,
            automaticWorkoutWriteRetryEnabled: true)
        let groupModel = GroupModel(auth: auth, defaults: defaults)
        let health = HealthKitSyncModel(auth: auth, defaults: defaults, weightReader: weightReader, now: now)
        let setConnectivity = SetConnectivityMonitor()
        // Bridge activity writes through AuthModel's account-scoped generation,
        // rather than directly to this SyncModel. An older GroupModel can finish
        // a POST after same-user reauthentication replaces MainTabView; the new
        // SyncModel observes the shared signal while the retired one rejects it
        // through its feature-session epoch.
        let accountID = auth.userID
        let epoch = auth.featureSessionEpoch
        let buddies = BuddyModel { [weak auth, weak groupModel] in
            guard let auth else { return false }
            return auth.featureSessionEpoch == epoch && auth.userID == accountID
                && auth.phase == .signedIn && !auth.isReviewAccount && auth.featureJWT != nil
                && groupModel?.changingGroupSafety == false
        }
        buddies.setSession(jwt: auth.featureJWT, userID: auth.isReviewAccount ? nil : accountID)
        self.buddies = buddies
        groupModel.onBuddyAccessChanged = { [weak buddies] in
            buddies?.invalidate()
            if buddies?.hasCurrentSession == true { Task { await buddies?.refresh() } }
        }
        groupModel.suggestedSports = { [weak sync] in
            guard let sync else { return PendingActivity.kinds }
            return ManualSportChoices.suggestions(sync: sync)
        }
        groupModel.onActivityPersisted = {
            [weak auth] in auth?.noteActivityPersisted(for: accountID)
        }
        // HealthKit pushes land in external_activities (source='healthkit'),
        // which ride /api/state — so a completed sync must refresh the personal
        // calendar/agenda just like a manual activity does.
        health.onActivitiesPersisted = {
            [weak auth] in auth?.noteActivityPersisted(for: accountID)
        }
        // Recorded runs upload to intervals.icu with this account's bearer;
        // the server refreshes its activity cache, so the calendar refreshes.
        let runs = RunRecorderModel(
            accountID: accountID,
            jwt: { [weak auth] in
                guard let auth, auth.userID == accountID else { return nil }
                return auth.featureJWT
            },
            onUnauthorized: { [weak auth] in
                guard let auth, auth.userID == accountID else { return }
                auth.requireReauthentication()
            },
            onUploaded: { [weak auth] in auth?.noteActivityPersisted(for: accountID) },
            // A saved planned run logs its slot, so today shows it done.
            onScopedPlannedRunSaved: { [weak sync] slotID, date, movingSeconds, sessionSlot in
                await sync?.logRecordedRun(slotID: slotID, date: date, movingSeconds: movingSeconds, sessionSlot: sessionSlot) ?? false
            },
            now: now)
        setConnectivity.onSatisfiedTransition = { [weak sync, weak groupModel] in
            Task { await sync?.recoverWorkoutWrites() }
            Task { await groupModel?.drainOutbox() }
        }
        self.sync = sync
        self.group = groupModel
        self.health = health
        self.runs = runs
        self.connectivity = setConnectivity
        // Today widget and opt-in workout reminders follow this account's
        // published projection and are cleared at its feature boundary.
        self.agenda = TrainingAgendaPublisher(sync: sync, auth: auth, now: now)
        // The set this account's runner is on shows on its Apple Watch,
        // whose taps reach this runner only.
        self.watchWorkout = WatchWorkoutPublisher(sync: sync, auth: auth)
        self.classes = ClassesModel(
            accountID: accountID,
            jwt: { [weak auth] in
                guard let auth, auth.userID == accountID else { return nil }
                return auth.featureJWT
            },
            onUnauthorized: { [weak auth] refused in
                guard let auth, auth.userID == accountID, auth.featureJWT == refused else { return }
                auth.requireReauthentication()
            },
            now: now)
        // Finished workouts and runs count toward asking for a rating.
        let reviewPrompt = ReviewPromptModel(preferences: defaults.preferences)
        self.reviewPrompt = reviewPrompt
        sync.onWorkoutFinished = { [weak reviewPrompt] date in reviewPrompt?.noteCompletion(on: date) }
        runs.onRunFinished = { [weak reviewPrompt] endedAt in reviewPrompt?.noteRunFinished(at: endedAt) }
        // A linked iPad's controls reach this account's runner only.
        stationLink.onCommand = { [weak sync] command in
            guard let sync else { return .refused(command, StationLinkCommandReceipt.openWorkout) }
            return await StationLinkCommandRunner.apply(command, to: sync)
        }
        // The tab shell reads runner lifecycle state as well as owning its
        // models. Forward changes so first-start, minimize and completion
        // update its chrome immediately, without an unrelated tab interaction.
        syncObservation = sync.objectWillChange.sink { [weak self] _ in
            self?.objectWillChange.send()
        }
        reviewPromptObservation = reviewPrompt.objectWillChange.sink { [weak self] _ in
            self?.objectWillChange.send()
        }
    }
}

/// A rating request waits until nothing is in progress: no workout on the
/// runner, no run recorder or partner session on screen, the app in front.
private struct ReviewPromptMoment: Equatable {
    var due: Bool
    var quiet: Bool
}

struct MainTabView: View {
    @ObservedObject var auth: AuthModel
    @StateObject private var models: MainTabModels
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.requestReview) private var requestReview

    @State private var showHealthSettings = false
    /// Keep presentation and its seed together so the first sheet open
    /// cannot capture a stale activity name.
    private struct ActivityLogRequest: Identifiable {
        let id = UUID()
        var name: String?
    }
    @State private var activityLogRequest: ActivityLogRequest?
    @State private var showRunRecorder = false
    @State private var selectedTab: Tab = .today
    /// Bumped when Today's week opens Activity, so it shows its top page.
    @State private var activityRootRequest = 0
    @State private var isWorkoutFocused = true
    @State private var partnerOpen = false
    /// Profile opens as a sheet from the avatar on each tab's bar.
    @State private var showProfile = false
    @State private var showJoinedFeed = false
    @State private var buddyTodayRequest = 0
    @State private var buddyAttention = 0
    /// From opening Profile until its sheet has finished closing. Member
    /// entries (coach setup, invites, approvals) wait for it.
    @State private var profileSheetUp = false
    @AppStorage(StationLink.enabledAccountDefaultsKey) private var stationLinkEnabledAccount = ""

    private var sync: SyncModel { models.sync }
    private var groupModel: GroupModel { models.group }
    private var health: HealthKitSyncModel { models.health }
    /// Nil in App Store builds, where classes from the calendar don't ship yet.
    private var classesModel: ClassesModel? {
        #if APP_STORE_BUILD
        return nil
        #else
        return auth.isReviewAccount ? nil : models.classes
        #endif
    }

    enum Tab { case today, plan, activity, buddies }

    init(auth: AuthModel, defaults: LocalPersistence = .standard, now: @escaping () -> Date = Date.init,
         weightReader: (any BodyWeightReading)? = nil) {
        self.auth = auth
        _models = StateObject(wrappedValue: MainTabModels(auth: auth, defaults: defaults, now: now, weightReader: weightReader))
    }

    var body: some View {
        TabView(selection: $selectedTab) {
            TodayView(sync: sync,
                      auth: auth,
                      stationLink: models.stationLink,
                      onLogActivity: {
                          activityLogRequest = ActivityLogRequest(name: nil)
                      },
                      onLogPlannedActivity: { name in
                          activityLogRequest = ActivityLogRequest(name: name)
                      },
                      onRecordRun: RunRecorderModel.isSupported ? {
                          models.runs.plannedRun = nil
                          showRunRecorder = true
                      } : nil,
                      onStartRun: RunRecorderModel.isSupported ? { run in
                          // A run already recording keeps the plan it started with.
                          if !models.runs.isRecording {
                              var scoped = run
                              scoped.sessionSlot = models.sync.currentWorkoutScope.slot
                              models.runs.plannedRun = scoped
                          }
                          showRunRecorder = true
                      } : nil,
                      isWorkoutFocused: isWorkoutFocused,
                      onMinimizeWorkout: { isWorkoutFocused = false },
                      onResumeWorkout: resumeWorkout,
                      onPartnerOpenChange: { partnerOpen = $0 },
                      onOpenActivity: {
                          activityRootRequest += 1
                          selectedTab = .activity
                      },
                      buddyTodayRequest: buddyTodayRequest,
                      classes: classesModel)
                .tint(Theme.accent)
                .tabItem {
                    Label("Today", systemImage: "figure.strengthtraining.traditional")
                }
                .tag(Tab.today)
            // Saved workouts, the weekly schedule and the calendar in one
            // place instead of behind Today.
            WorkoutsView(sync: sync, onStart: startFromPlan, isTabRoot: true,
                         onShowWorkout: resumeWorkout)
                .tint(Theme.accent)
                .tabItem { Label("Plan", systemImage: "list.bullet.clipboard") }
                .tag(Tab.plan)
            // What you've done: past workouts, runs and logged activities,
            // with the progress trends on its other side.
            ActivityTabView(sync: sync, weight: health.weight,
                            onHealthSettings: { showHealthSettings = true },
                            onShowWorkout: resumeWorkout, rootRequest: activityRootRequest)
                .tint(Theme.accent)
                .tabItem { Label("Activity", systemImage: "chart.line.uptrend.xyaxis") }
                .tag(Tab.activity)
            Group {
                if auth.isReviewAccount {
                    ContentUnavailableView("Personal sign-in required", systemImage: "person.2.fill",
                        description: Text("Sign in with a personal account to connect with a buddy."))
                } else {
                    NavigationStack {
                        BuddyListView()
                            .toolbar { ToolbarItem(placement: .topBarTrailing) { ProfileButton() } }
                            // Preserve the destination of a previously issued
                            // group invite. It creates no buddy relationship.
                            .navigationDestination(isPresented: $showJoinedFeed) {
                                GroupTabView(groupModel: groupModel, auth: auth)
                            }
                    }
                }
            }
                .tint(Theme.accent)
                .tabItem {
                    // The badge itself isn't in the accessibility tree.
                    Label("Buddies", systemImage: "person.2.fill")
                        .accessibilityValue(Text(buddyAttention > 0 ? "\(buddyAttention) waiting" : ""))
                }
                .badge(buddyAttention)
                .tag(Tab.buddies)
        }
        .environmentObject(models.buddies)
        .buddyNotifications(buddies: models.buddies) { destination in
            // Leave the runner intact. Its focused and finish screens
            // do not include the Today card, so use the full list.
            showJoinedFeed = false
            let showBuddies = destination == .buddies || sync.running || sync.finished
            if !showBuddies { buddyTodayRequest &+= 1 }
            selectedTab = showBuddies ? .buddies : .today
        }
        // Observed here, since a tab nobody has opened yet has no content.
        .onReceive(models.buddies.$state) { buddyAttention = $0.attention }
        .onChange(of: auth.featureJWT) { _, jwt in
            models.buddies.setSession(jwt: jwt, userID: auth.isReviewAccount ? nil : auth.userID)
        }
        .task(id: buddyRefresh) {
            guard scenePhase == .active, !auth.isReviewAccount,
                  selectedTab == .buddies || selectedTab == .today else { return }
            await models.buddies.refresh(afterChange: true)
        }
        // Profile isn't a tab: settings are visited rarely, so the avatar on
        // every tab's bar opens it as a sheet.
        .environment(\.profileEntry, ProfileEntry(groupModel: groupModel, open: {
            profileSheetUp = true
            showProfile = true
        }))
        .sheet(isPresented: $showProfile, onDismiss: { profileSheetUp = false }) {
            ProfileView(groupModel: groupModel, auth: auth, health: health, sync: sync,
                        runs: models.runs, classes: classesModel, onDone: { showProfile = false })
                .tint(Theme.accent)
        }
        // The selected tab is brand orange; each tab's content keeps the
        // navy accent for its own controls.
        .tint(Theme.signal)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if sync.running && !isWorkoutFocused && selectedTab != .today {
                Button(action: resumeWorkout) {
                    HStack(spacing: 12) {
                        Image(systemName: "figure.strengthtraining.traditional")
                        Text(sync.finished ? "Review workout" : "Resume workout").font(.headline)
                        Spacer()
                        Image(systemName: "arrow.up.right")
                    }
                    .padding(.horizontal, 20)
                    .frame(minHeight: 52)
                    .foregroundStyle(Theme.accent)
                    .background(Theme.surface)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("workout.resume")
            }
        }
        .onChange(of: sync.running) { _, running in
            if running { isWorkoutFocused = true }
        }
        .onChange(of: sync.currentWorkoutScope) { _, _ in
            // A switch followed immediately by a start can leave `running`
            // true across renders, including when another tab starts it.
            // Retire the old Station arm and Undo even for the same template.
            models.stationLink.resetWorkout()
            models.stationLink.setWorkoutActive(sync.running && scenePhase == .active)
        }
        // A linked iPad follows and controls the workout whichever tab or
        // screen the iPhone shows; it pauses only when the iPhone app leaves
        // the foreground, which also closes the local connection.
        .background {
            StationWorkoutDisplayPublisher(sync: sync, link: models.stationLink,
                enabled: StationLink.phoneAccount(storedAccount: stationLinkEnabledAccount, auth: auth) != nil
                    && sync.running && !partnerOpen,
                paused: scenePhase == .background)
                .id(sync.currentWorkoutScope)
        }
        // While a linked iPad shows the workout, keep this iPhone awake so the
        // connection survives a quiet set or rest.
        .onChange(of: sync.running && scenePhase == .active, initial: true) { _, active in
            models.stationLink.setWorkoutActive(active)
        }
        .onDisappear { models.stationLink.setWorkoutActive(false) }
        .task {
            guard let initiatingUserID = auth.userID else { return }
            await auth.checkAppleCredentialState()
            guard auth.featureJWT != nil, auth.userID == initiatingUserID else { return }
            // Renew before the first authenticated pull when the fixed-expiry
            // app JWT is within its seven-day window. Offline failure is soft;
            // an expired/revoked bearer moves AuthModel to reauthentication.
            await auth.renewSessionIfNeeded()
            guard auth.featureJWT != nil, auth.userID == initiatingUserID else { return }
            await sync.recoverWorkoutWrites()
            guard auth.featureJWT != nil, auth.userID == initiatingUserID else { return }
            // Register the HealthKit observer + run an incremental sync if the
            // user has connected Apple Health (no-op otherwise). Anchored
            // foreground sync is the source of truth (background delivery is
            // best-effort); this is the reliable per-launch pass.
            health.start()
            // Reattach a run whose workout survived the app stopping, or
            // finish and upload one that didn't.
            if await models.runs.recover() { showRunRecorder = true }
            guard auth.featureJWT != nil, auth.userID == initiatingUserID else { return }
            await classesModel?.sync()
        }
        .onChange(of: scenePhase) { _, new in
            // Group data may have changed while backgrounded. Keep showing the
            // cached groups through the authentication waits, then revalidate
            // the whole roster in place and drain queued private writes.
            if new == .active {
                // Whichever tab is showing, so the iPad link recovers too.
                models.stationLink.appBecameActive()
                Task {
                    guard let initiatingUserID = auth.userID else { return }
                    await auth.checkAppleCredentialState()
                    guard auth.featureJWT != nil, auth.userID == initiatingUserID else { return }
                    await auth.renewSessionIfNeeded()
                    guard auth.featureJWT != nil, auth.userID == initiatingUserID else { return }
                    await sync.finishTimedSetIfDue()
                    guard auth.featureJWT != nil, auth.userID == initiatingUserID else { return }
                    await sync.recoverWorkoutWrites()
                    guard auth.featureJWT != nil, auth.userID == initiatingUserID else { return }
                    await groupModel.reloadGroupState(revalidate: true)
                    guard auth.featureJWT != nil, auth.userID == initiatingUserID else { return }
                    // Pull any workouts recorded while we were backgrounded.
                    await health.sync()
                    guard auth.featureJWT != nil, auth.userID == initiatingUserID else { return }
                    await models.runs.uploadPending()
                    guard auth.featureJWT != nil, auth.userID == initiatingUserID else { return }
                    // Classes booked or moved while the app was away.
                    await classesModel?.sync()
                }
            }
        }
        .sheet(isPresented: $showHealthSettings) {
            NavigationStack {
                AppleHealthSettingsView(health: health, groupModel: groupModel)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Done") { showHealthSettings = false }
                        }
                    }
            }
        }
        .modifier(ActivityReplayNotice(group: groupModel))
        .sheet(item: $activityLogRequest) { request in
            // Today and Shared activity log to the same account-scoped outbox.
            // Logging an activity never requires a group or a connected provider.
            LogActivitySheet(groupModel: groupModel, now: models.now, plannedName: request.name)
        }
        .fullScreenCover(isPresented: $showRunRecorder) {
            RunRecorderView(model: models.runs) { showRunRecorder = false }
        }
        // After the member's third finished workout or run, ask for a rating
        // two seconds into a quiet moment: the workout's summary on Today, or
        // just after closing the run recorder. Never on a tap or mid-workout.
        .task(id: reviewPromptMoment) {
            guard reviewPromptMoment.due, reviewPromptMoment.quiet else { return }
            try? await Task.sleep(for: .seconds(2))
            guard !Task.isCancelled, reviewPromptMoment.due, reviewPromptMoment.quiet else { return }
            models.reviewPrompt.markAsked()
            #if !DEBUG
            // Debug builds always show StoreKit's sheet, which would stand
            // in front of UI tests; TestFlight and App Store builds ask.
            requestReview()
            #endif
        }
        // The Today widget and workout reminders open Today; navigation only.
        .onReceive(NotificationCenter.default.publisher(for: TrainingAgendaLink.openToday)) { _ in
            resumeWorkout()
        }
        .modifier(MemberEntryPresentation(auth: auth, sync: sync, groupModel: groupModel,
                                          health: health,
                                          stationLink: models.stationLink,
                                          buddies: models.buddies,
                                          onBuddyInvite: { selectedTab = .buddies },
                                          onJoined: {
                                              selectedTab = .buddies
                                              showJoinedFeed = true
                                          },
                                          // The approval sheet stands on its own; AI
                                          // access is managed in Profile afterwards.
                                          onCoach: {},
                                          onWorkout: resumeWorkout,
                                          isBlocked: profileSheetUp))
        // Setting up the coach from Profile, or an invite or approval link
        // arriving while it's open, closes Profile so that entry can show.
        .onChange(of: auth.nextEntryIntent?.id) { _, id in
            if id != nil { showProfile = false }
        }
    }

    /// Keep both surfaces current after foregrounding, completing a workout,
    /// or importing an activity while already on Today.
    private struct BuddyRefresh: Equatable {
        let active: Bool
        let tab: Tab
        let trainingRevision: UInt64
        let day: String
        let jwt: String?
    }

    private var buddyRefresh: BuddyRefresh {
        BuddyRefresh(active: scenePhase == .active, tab: selectedTab,
                     trainingRevision: sync.summaryRevision, day: sync.todayString, jwt: auth.featureJWT)
    }

    private var reviewPromptMoment: ReviewPromptMoment {
        ReviewPromptMoment(
            due: models.reviewPrompt.isDue,
            quiet: scenePhase == .active && !sync.running && !showRunRecorder
                && !partnerOpen && models.runs.phase == .idle)
    }

    private func resumeWorkout() {
        isWorkoutFocused = true
        selectedTab = .today
    }

    /// Start (or continue) a saved workout chosen on the Plan tab, then show
    /// it on Today, where the runner lives. Details disable Start when today
    /// is already completed or another workout blocks a new one.
    private func startFromPlan(_ id: String) {
        guard !continueRunner(id) else { return }
        Task { @MainActor in
            await RestCue.requestNotificationPermissionIfNeeded()
            // The permission prompt can outlast a start from elsewhere.
            guard !continueRunner(id) else { return }
            if sync.hasResumableWorkout && sync.resumableCheckpoint?.selectedDayID == id {
                sync.resumeWorkout()
            } else {
                sync.startOverride(dayID: id)
            }
            resumeWorkout()
        }
    }

    /// A workout already on the runner carries on as it is: starting it again
    /// would reset its progress, and another can't replace it. Returns
    /// whether the runner was busy.
    private func continueRunner(_ id: String) -> Bool {
        guard sync.running else { return false }
        if sync.selectedDayID == id { resumeWorkout() }
        return true
    }
}
