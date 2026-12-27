import CoreLocation
import Foundation
import HealthKit
import UIKit

/// Records one outdoor run at a time (docs/plans/run-recorder P1(b)). The
/// workout engine saves it to Apple Health; the route, totals and heart rate
/// are checkpointed into `RunRecordingStore` every few seconds, so a crash or
/// a dead battery keeps the run, and a finished run uploads to Tres Fort,
/// which keeps it with its route and sends a copy to intervals.icu when the
/// account is connected (P5), through `RunRecordingUploader` on finish,
/// launch and foreground. A run started from a planned workout logs that
/// slot as done when saved (docs/plans/planned-runs P7). While it
/// records, a Live Activity mirrors it on the Lock Screen with pause, resume
/// and finish, and each mile or kilometer can be announced (P2). A Bluetooth
/// heart rate strap the member set up reconnects while the recorder is open
/// or a run records, and its readings join the run. After a saved run the
/// strap keeps feeding the summary live, and its readings one and two
/// minutes after the stop are kept as the run's heart rate recovery (P7).
/// The barometer records the run's climb, and the summary scores the run's
/// training load from the member's run thresholds (P7).
@MainActor
final class RunRecorderModel: ObservableObject {
    enum Phase: Equatable {
        case idle
        /// Looking for a run the app stopped in the middle of; nothing can
        /// start until it is reattached or finished.
        case recovering
        case starting
        case running
        case paused
        case ending
        case finished
        case failed(String)
    }

    enum UploadStatus: Equatable {
        case idle
        case uploading
        /// Tres Fort kept the run and intervals.icu has a copy.
        case uploaded
        /// Tres Fort kept the run; intervals.icu isn't connected.
        case keptInTresFort
        /// Tres Fort kept the run, but the intervals.icu copy failed. The
        /// file stays on this iPhone to retry it.
        case waitingForIntervals
        /// The run stays on this iPhone and retries on the next launch or
        /// foreground.
        case waiting
        /// An older Worker without intervals.icu: Apple Health has the run
        /// with its route, so nothing waits on this iPhone.
        case notConnected
    }

    @Published private(set) var phase: Phase = .idle
    @Published private(set) var run: RecordedRun?
    @Published private(set) var uploadStatus: UploadStatus = .idle
    /// Something the member should know about a kept run, such as Apple
    /// Health not saving the workout.
    @Published private(set) var note: String?
    @Published private(set) var latestHeartRate: RecordedRun.HeartRateSample?
    /// Where `latestHeartRate` came from.
    @Published private(set) var heartRateSource: HeartRateSource?
    /// The cool-down after a saved run, while the strap stays connected:
    /// the heart rate at the stop and one and two minutes later (P7). Nil
    /// without a strap reading at the stop.
    @Published private(set) var recovery: HeartRateRecoveryMeasurement?
    /// The run whose cool-down is being measured; it uploads once that ends.
    @Published private(set) var measuringRecoveryOf: UUID?
    /// Horizontal accuracy of the latest GPS fix, in meters, while the
    /// recorder is open or recording.
    @Published private(set) var gpsAccuracy: CLLocationAccuracy?
    /// The plan slot the recorder was opened for, if any. It stays through
    /// the run and clears when the member closes the recorder.
    @Published var plannedRun: PlannedRun?
    /// The member's thresholds, kept on this iPhone so a run recorded
    /// offline still shows its load. Refreshed when the recorder opens.
    @Published private(set) var thresholds: [AthleteThreshold] = []
    /// The planned workout a saved run marked done, by name. Nil until then.
    @Published private(set) var completedWorkoutName: String?
    /// The steps the recording run follows, read from its checkpoint. Empty
    /// for a run without a plan.
    @Published private(set) var planSteps: [RunPlan.ExpandedStep] = []
    /// Per-device choices, kept between runs.
    @Published var unit: RunDistanceUnit {
        didSet {
            guard unit != oldValue else { return }
            defaults.set(unit.rawValue, forKey: Self.unitKey)
            if let run, isRecording {
                splits = RunSplitTracker(unit: unit, meters: run.distanceMeters,
                                         movingSeconds: run.activeSeconds(at: now()))
                refreshLiveActivity(force: true)
            }
        }
    }
    @Published var announcesSplits: Bool {
        didSet { defaults.set(announcesSplits, forKey: Self.announceKey) }
    }
    /// Pause when the runner stops and resume when they go again. On unless
    /// the member turns it off.
    @Published var autoPauses: Bool {
        didSet { defaults.set(autoPauses, forKey: Self.autoPauseKey) }
    }
    /// The large-number running layout instead of the map.
    @Published var showsGlance: Bool {
        didSet { defaults.set(showsGlance, forKey: Self.glanceKey) }
    }
    /// The numbers the running layout shows, top to bottom.
    @Published var glanceMetrics: [RunMetric] {
        didSet { defaults.set(glanceMetrics.map(\.rawValue), forKey: Self.glanceMetricsKey) }
    }
    let heartRateMonitor: HeartRateMonitor

    static let unitKey = RunDistanceUnit.preferenceKey
    static let announceKey = "runRecorder.announceSplits"
    static let autoPauseKey = "runRecorder.autoPause"
    static let glanceKey = "runRecorder.glance"
    static let glanceMetricsKey = "runRecorder.glanceMetrics"

    /// Seconds between checkpoints while route points arrive.
    static let checkpointInterval: TimeInterval = 10
    /// Seconds between Live Activity updates for distance and pace; the
    /// clock runs on its own, and pause and resume update at once.
    static let liveActivityInterval: TimeInterval = 5
    /// A fix this precise means GPS has locked on and the run can start.
    static let gpsReadyAccuracy: CLLocationAccuracy = 20
    /// A run shorter than either of these has nothing worth analyzing, so it
    /// isn't saved or uploaded.
    static let minimumSeconds: TimeInterval = 60
    static let minimumMeters: Double = 100

    private let accountID: String?
    private let baseURL: URL?
    private let api: RecordingUploadAPI
    private let jwt: @MainActor () -> String?
    private let onUnauthorized: @MainActor () -> Void
    private let onUploaded: @MainActor () -> Void
    /// A run the member just finished and kept, with its end time. The tab
    /// shell counts it toward asking for an App Store rating.
    var onRunFinished: (@MainActor (Date) -> Void)?
    /// Logs a saved planned run against its slot (slot id, run date, moving
    /// seconds); true when the plan recorded it.
    private let onScopedPlannedRunSaved: (@MainActor (String, String, Int, Int) async -> Bool)?
    private let onPlannedRunSaved: @MainActor (String, String, Int) async -> Bool
    private let makeEngine: @MainActor () -> RunWorkoutEngine?
    private let makeLocation: @MainActor () -> RunLocationSource
    private let makeAltimeter: @MainActor () -> RunAltimeter
    private let makeMotion: @MainActor () -> RunMotionSource
    private let loadThresholds: @MainActor (String) async throws -> [AthleteThreshold]
    private let now: @MainActor () -> Date
    private let defaults: UserDefaults
    private let liveActivity: RunLiveActivityPresenting
    private let makeSpeaker: @MainActor () -> RunSplitSpeaking

    private var cachedStore: RunRecordingStore?
    private var engine: RunWorkoutEngine?
    private var location: RunLocationSource?
    private var altimeter: RunAltimeter?
    /// The accelerometer's motion level, for auto-pause.
    private var motion: RunMotionSource?
    /// Added to this altimeter session's readings so they carry on from the
    /// run's last kept reading, also after the app was stopped mid-run.
    private var altitudeBase: Double?
    /// GPS started when the recorder opened, handed to the run on start.
    private var warmLocation: RunLocationSource?
    private var lastCheckpoint: Date?
    private var builderMoving: Double = 0
    private var isUploading = false
    /// A run's cool-down ended while an upload ran, so another pass sends it.
    private var uploadAgain = false
    private var splits: RunSplitTracker?
    private var speaker: RunSplitSpeaking?
    private var lastActivityUpdate: Date?
    /// The recorder screen is showing.
    private var isOpen = false
    /// Watches GPS speed for auto-pause and resume.
    private var autoPauseDetector = RunAutoPause()
    /// The accelerometer's quarter-second levels and footfalls, kept with the
    /// run at each checkpoint and at the end (P4), not published on every
    /// reading.
    private var motionTrace: RecordedRun.MotionTrace?
    /// The latest fix auto-pause considered, so a late or repeated fix
    /// can't count twice.
    private var lastSpeedFix: Date?
    /// Moves the plan on at least once a second, and right on each of a
    /// timed step's last three seconds and its end, so the countdown beeps
    /// and the next step's announcement come on time even when no new
    /// distance or heart rate arrives.
    private var planTicker: Task<Void, Never>?
    /// The 3-2-1 beeps before a timed step ends (P9).
    private var stepCountdown = RunStepCountdown()
    /// The progress before each step the plan ended on its own since the
    /// last skip, so a pause dated back to a GPS fix can undo a step that
    /// only ended because of the time the pause removes.
    private var planHistory: [RunPlanProgress] = []
    /// Decides when to say the run is off or back on the step's target.
    private var targetCoach = RunTargetCoach()
    /// Heart rate cues use the average over this many seconds.
    static let heartRateWindow: TimeInterval = 15
    /// After the run, the strap's reading shows live for this long.
    static let liveHeartRateWindow: TimeInterval = 5 * 60
    /// A reading older than this isn't live any more.
    static let heartRateFreshness: TimeInterval = 15
    /// Settles the cool-down's marks once a second, for a strap that goes
    /// quiet or drops.
    private var recoveryTicker: Task<Void, Never>?

    /// Recording uses the iOS 26 iPhone workout session API.
    static var isSupported: Bool {
        guard #available(iOS 26.0, *) else { return false }
        return HKHealthStore.isHealthDataAvailable() && UIDevice.current.userInterfaceIdiom == .phone
    }

    init(accountID: String?,
         baseURL: URL? = nil,
         api: RecordingUploadAPI = APIClient(),
         jwt: @escaping @MainActor () -> String?,
         onUnauthorized: @escaping @MainActor () -> Void = {},
         onUploaded: @escaping @MainActor () -> Void = {},
         onScopedPlannedRunSaved: (@MainActor (String, String, Int, Int) async -> Bool)? = nil,
         onPlannedRunSaved: @escaping @MainActor (String, String, Int) async -> Bool = { _, _, _ in false },
         makeEngine: (@MainActor () -> RunWorkoutEngine?)? = nil,
         makeLocation: (@MainActor () -> RunLocationSource)? = nil,
         makeAltimeter: (@MainActor () -> RunAltimeter)? = nil,
         makeMotion: (@MainActor () -> RunMotionSource)? = nil,
         loadThresholds: (@MainActor (String) async throws -> [AthleteThreshold])? = nil,
         now: @escaping @MainActor () -> Date = Date.init,
         defaults: UserDefaults = .standard,
         liveActivity: RunLiveActivityPresenting? = nil,
         makeSpeaker: (@MainActor () -> RunSplitSpeaking)? = nil,
         heartRateMonitor: HeartRateMonitor? = nil) {
        self.accountID = accountID
        self.baseURL = baseURL
        self.api = api
        self.jwt = jwt
        self.onUnauthorized = onUnauthorized
        self.onUploaded = onUploaded
        self.onPlannedRunSaved = onPlannedRunSaved
        self.onScopedPlannedRunSaved = onScopedPlannedRunSaved
        self.makeEngine = makeEngine ?? {
            guard #available(iOS 26.0, *) else { return nil }
            return HealthRunWorkoutEngine()
        }
        self.makeLocation = makeLocation ?? { CoreLocationRunSource() }
        self.makeAltimeter = makeAltimeter ?? { BarometerRunAltimeter() }
        self.makeMotion = makeMotion ?? { AccelerometerRunMotion() }
        self.loadThresholds = loadThresholds ?? { token in try await APIClient().athleteThresholds(jwt: token) }
        self.now = now
        self.defaults = defaults
        self.liveActivity = liveActivity ?? SystemRunLiveActivity()
        self.makeSpeaker = makeSpeaker ?? { SystemRunSplitSpeaker() }
        self.heartRateMonitor = heartRateMonitor ?? HeartRateMonitor(defaults: defaults, now: now)
        unit = defaults.string(forKey: RunRecorderModel.unitKey).flatMap(RunDistanceUnit.init(rawValue:)) ?? .miles
        announcesSplits = defaults.bool(forKey: RunRecorderModel.announceKey)
        autoPauses = defaults.object(forKey: RunRecorderModel.autoPauseKey) as? Bool ?? true
        showsGlance = defaults.bool(forKey: RunRecorderModel.glanceKey)
        let metrics = (defaults.stringArray(forKey: RunRecorderModel.glanceMetricsKey) ?? [])
            .compactMap(RunMetric.init(rawValue:))
        glanceMetrics = metrics.isEmpty ? RunMetric.glanceDefault : metrics
        if let key = thresholdsCacheKey, let data = defaults.data(forKey: key),
           let cached = try? JSONDecoder().decode([AthleteThreshold].self, from: data) {
            thresholds = cached
        }
    }

    var isRecording: Bool { phase == .running || phase == .paused || phase == .ending }

    var gpsReady: Bool { (gpsAccuracy ?? .infinity) <= Self.gpsReadyAccuracy }

    /// The current pause was started by auto-pause, so moving again resumes
    /// it. Kept in the checkpoint, so a recovered run still resumes.
    var isAutoPaused: Bool { phase == .paused && run?.pauses.last?.automatic == true }

    /// Ending now would save nothing: under a minute or 100 m.
    var isTooShortToSave: Bool {
        guard let run else { return true }
        return run.activeSeconds(at: now()) < Self.minimumSeconds || run.distanceMeters < Self.minimumMeters
    }

    #if DEBUG && targetEnvironment(simulator)
    /// Render the real Step page without starting GPS, HealthKit or a workout.
    static func listingInterval() -> RunRecorderModel {
        let model = RunRecorderModel(accountID: nil, jwt: { nil },
                                     defaults: UserDefaults(suiteName: "listing.interval")!)
        let steps = AppStoreListingFixtureData.runSteps
        let now = Date()
        // 10 min warm-up, two 3:00/2:00 rounds, then 78 s of work.
        var sample = RecordedRun(startedAt: now.addingTimeInterval(-1278), name: "Interval run")
        sample.movingSeconds = 1278
        sample.distanceMeters = 4060
        sample.points = (0...30).map { i in
            RecordedRun.RoutePoint(timestamp: now.addingTimeInterval(Double(i - 30)),
                                   latitude: 37.77 + Double(i) / 30890, longitude: -122.48,
                                   altitude: nil, horizontalAccuracy: 4)
        }
        let heartRate = RecordedRun.HeartRateSample(timestamp: now, beatsPerMinute: 158)
        sample.heartRates = [heartRate]
        model.latestHeartRate = heartRate
        var following = RunPlanFollowing(runSteps: steps)
        model.planSteps = RunPlan(json: steps)?.expandedSteps ?? []
        _ = following.progress.advance(model.planSteps, movingSeconds: sample.movingSeconds,
                                       meters: sample.distanceMeters)
        sample.plan = following
        model.run = sample
        model.phase = .running
        return model
    }
    #endif

    // MARK: - Opening and closing

    /// The recorder opened: reconnect the heart rate strap. GPS warms up from
    /// the view, whenever the start screen shows.
    func opened() {
        isOpen = true
        heartRateMonitor.connectSaved()
        Task { await refreshThresholds() }
    }

    // MARK: - Training load

    /// Erased with the account (`AccountLocalState.clear`).
    private var thresholdsCacheKey: String? { accountID.map { AccountLocalState.runThresholdsKey(userID: $0) } }

    /// Reads the member's thresholds and keeps them for the next run. A
    /// failure keeps the ones from before, and an answer that arrives after
    /// the account signed out or was deleted is dropped, so it can't put
    /// back what deleting the account erased.
    func refreshThresholds() async {
        guard let token = jwt(), let rows = try? await loadThresholds(token), jwt() != nil else { return }
        thresholds = rows
        if let key = thresholdsCacheKey, let data = try? JSONEncoder().encode(rows) {
            defaults.set(data, forKey: key)
        }
    }

    /// The saved run's training load, scored as Tres Fort scores it from
    /// the run thresholds in effect on its date. Nil before the run is saved
    /// and when there is nothing to score it against.
    var load: RunLoad.Result? {
        guard phase == .finished, let run, run.isFinished else { return nil }
        let heartRate = AthleteThresholdHistory.inEffect(thresholds, sport: .run, metric: .heartRate, on: run.date)
        let pace = AthleteThresholdHistory.inEffect(thresholds, sport: .run, metric: .pace, on: run.date)
        return RunLoad.estimate(run, movingSeconds: run.movingSeconds,
                                thresholdHeartRate: heartRate?.value, thresholdPacePerKm: pace?.value)
    }

    /// Whether the member set a run threshold heart rate or pace at all.
    var hasRunThresholds: Bool {
        thresholds.contains { $0.sport == ThresholdSport.run.rawValue
            && ($0.metric == ThresholdMetric.heartRate.rawValue || $0.metric == ThresholdMetric.pace.rawValue) }
    }

    /// The recorder closed. A run that records keeps its GPS and strap.
    func closed() {
        isOpen = false
        finishRecovery()
        coolDownGPS()
        if !isRecording && phase != .starting && phase != .recovering { heartRateMonitor.release() }
    }

    // MARK: - GPS before the start

    /// Asks for location when the recorder opens and starts GPS, so the first
    /// fix (often 10 to 30 seconds outdoors) arrives before the run starts.
    /// A refusal is left for Start to explain.
    func warmUpGPS() async {
        guard phase == .idle || isFailed, warmLocation == nil, location == nil else { return }
        let source = makeLocation()
        guard await source.requestAccess() == .granted,
              phase == .idle || isFailed, warmLocation == nil, location == nil else { return }
        source.onLocations = { [weak self] in self?.handle($0) }
        source.warmUp()
        warmLocation = source
    }

    /// The recorder closed without starting a run.
    func coolDownGPS() {
        guard let warmLocation, location == nil, phase != .starting else { return }
        warmLocation.stop()
        warmLocation.onLocations = nil
        self.warmLocation = nil
        gpsAccuracy = nil
    }

    // MARK: - Storage

    private func store(creating: Bool) -> RunRecordingStore? {
        if let cachedStore { return cachedStore }
        guard let accountID else { return nil }
        if !creating, let directory = try? RunRecordingStore.accountDirectory(accountID: accountID, baseURL: baseURL),
           !FileManager.default.fileExists(atPath: directory.path) {
            return nil
        }
        cachedStore = try? RunRecordingStore(accountID: accountID, baseURL: baseURL)
        return cachedStore
    }

    private func checkpoint(force: Bool = false) {
        guard let run else { return }
        let time = now()
        if !force, let lastCheckpoint, time.timeIntervalSince(lastCheckpoint) < Self.checkpointInterval { return }
        guard let store = store(creating: true) else { return }
        var saved = run
        if let motionTrace { saved.motionTrace = motionTrace }
        do {
            try store.save(saved)
            lastCheckpoint = time
        } catch {
            note = "This run couldn’t be saved on the iPhone. Keep the app open until you end it."
        }
    }

    // MARK: - Recording

    func start() async {
        guard phase == .idle || phase == .finished || isFailed else { return }
        finishRecovery()
        recovery = nil
        // An unfinished run comes first, even before launch recovery got to it.
        if (try? store(creating: false)?.unfinished()) != nil {
            phase = .idle
            if await recover() { return }
            guard phase == .idle else { return }
        }
        phase = .starting
        note = nil
        uploadStatus = .idle
        completedWorkoutName = nil
        latestHeartRate = nil
        heartRateSource = nil
        builderMoving = 0
        guard store(creating: true) != nil else {
            return fail("Très Fort couldn’t save a run on this iPhone. Check its storage and try again.")
        }
        let location = warmLocation ?? makeLocation()
        switch await location.requestAccess() {
        case .granted: break
        case .denied:
            return fail("Allow location for Très Fort in Settings to record the route.")
        case .approximate:
            return fail("Turn on Precise Location for Très Fort in Settings to record the route.")
        }
        guard let engine = makeEngine() else {
            return fail("Recording a run needs iOS 26 or later on iPhone.")
        }
        do {
            try await engine.requestAuthorization()
        } catch {
            return fail("Allow Apple Health access to record a run. \(error.localizedDescription)")
        }
        let altimeter = makeAltimeter()
        await altimeter.requestAccess()
        let startedAt = now()
        var run = RecordedRun(startedAt: startedAt)
        // The uploaded run carries the planned workout's name.
        run.name = plannedRun?.workoutName ?? "Run"
        run.plannedSlotID = plannedRun?.id
        run.plannedSessionSlot = plannedRun?.sessionSlot
        run.autoPauseOn = autoPauses
        if let steps = plannedRun?.runSteps, RunPlan(json: steps) != nil {
            run.plan = RunPlanFollowing(runSteps: steps)
        }
        do {
            try await engine.start(at: startedAt, recordingID: run.id)
        } catch {
            engine.discard()
            return fail("The workout didn’t start. \(error.localizedDescription)")
        }
        self.run = run
        bind(engine: engine, location: location, altimeter: altimeter)
        follow(run)
        splits = RunSplitTracker(unit: unit)
        phase = .running
        checkpoint(force: true)
        refreshLiveActivity(force: true)
        location.start()
        announceStep()
    }

    /// A pause the member asked for stays paused until they resume.
    func pause() { pause(auto: false) }

    /// An automatic pause starts at the fix that triggered it, which can
    /// arrive a few seconds later in a batch.
    private func pause(auto: Bool, at fixTime: Date? = nil) {
        guard phase == .running, var run else { return }
        let time = now()
        let floor = max(run.startedAt, run.pauses.last?.end ?? run.startedAt)
        let start = fixTime.map { min(max($0, floor), time) } ?? time
        run.pauses.append(.init(start: start, end: nil, automatic: auto ? true : nil))
        self.run = run
        phase = .paused
        autoPauseDetector.reset()
        if start < time {
            reconcilePlan()
            rewindCountdown()
        }
        engine?.pause()
        checkpoint(force: true)
        refreshLiveActivity(force: true)
        if auto { speak("Run paused.") }
    }

    func resume() { resume(at: nil) }

    /// An automatic resume ends the pause at the fix that triggered it, so
    /// the fixes kept after it count as moving.
    private func resume(at fixTime: Date?) {
        guard phase == .paused, var run else { return }
        let wasAuto = isAutoPaused
        let time = now()
        let floor = run.pauses.last?.start ?? run.startedAt
        run.closePause(at: fixTime.map { min(max($0, floor), time) } ?? time)
        self.run = run
        phase = .running
        autoPauseDetector.reset()
        engine?.resume()
        checkpoint(force: true)
        refreshLiveActivity(force: true)
        if wasAuto { speak("Run resumed.") }
    }

    /// Watches GPS while recording, one fix at a time. Only a fix the route
    /// would accept counts: precise enough, from this run and newer than the
    /// last. A fix without a speed reading still counts by its position.
    private func autoPause(after location: CLLocation) -> RunAutoPause.Change? {
        let time = location.timestamp
        guard autoPauses, let run,
              location.horizontalAccuracy >= 0,
              location.horizontalAccuracy <= RunLocationFilter.maximumHorizontalAccuracy,
              time >= run.startedAt, lastSpeedFix.map({ time > $0 }) ?? true else { return nil }
        lastSpeedFix = time
        if phase == .running { return autoPauseDetector.running(location) }
        if isAutoPaused { return autoPauseDetector.paused(location) }
        return nil
    }

    /// Saves the run to Health, keeps it for upload and sends it.
    func end() async {
        guard phase == .running || phase == .paused, var run else { return }
        if isTooShortToSave {
            // Nothing a provider could analyze; don't save a Health workout
            // or leave an upload.
            location?.stop()
            engine?.discard()
            unbind()
            liveActivity.endAll()
            try? store(creating: false)?.remove(id: run.id)
            note = "Runs under a minute or 100 m aren’t saved."
            phase = .finished
            return
        }
        phase = .ending
        let endedAt = now()
        location?.stop()
        run.closePause(at: endedAt)
        if let motionTrace { run.motionTrace = motionTrace }
        self.run = run
        var savedToHealth = false
        if let engine {
            if let climb = RunAltitude.climb(run) { engine.setElevationAscended(climb) }
            do {
                let ended = try await engine.end(at: endedAt)
                apply(ended.metrics)
                savedToHealth = ended.savedAll
                if !ended.savedAll {
                    note = "Apple Health didn’t keep the whole run. It stays on this iPhone until it uploads."
                }
            } catch {
                note = "Apple Health didn’t save this workout. The run stays on this iPhone until it uploads."
            }
        }
        guard var finished = self.run else { return }
        finished.endedAt = endedAt
        finished.savedToHealth = savedToHealth
        finished.movingSeconds = builderMoving > 0 ? builderMoving : finished.activeSeconds(at: endedAt)
        self.run = finished
        unbind()
        liveActivity.endAll()
        if finished.points.isEmpty && finished.distanceMeters < 1 {
            // Nothing a provider could analyze; don't leave an upload that
            // fails forever.
            try? store(creating: false)?.remove(id: finished.id)
            note = "No route was recorded, so there’s nothing to upload."
            phase = .finished
            return
        }
        checkpoint(force: true)
        phase = .finished
        onRunFinished?(endedAt)
        beginRecovery(finished)
        // The checkpoint carries the slot, so a run recovered after the app
        // was stopped still marks its workout done.
        if let slotID = finished.plannedSlotID,
           await logPlannedRun(slotID, run: finished) {
            completedWorkoutName = finished.name ?? plannedRun?.workoutName
        }
        // A run whose cool-down is measured uploads when that ends.
        if measuringRecoveryOf != finished.id { await uploadPending() }
    }

    // MARK: - After the run

    var isMeasuringRecovery: Bool { measuringRecoveryOf != nil }

    /// The connected strap read within the last few seconds.
    private var strapStreaming: Bool {
        guard heartRateMonitor.isConnected, let sample = heartRateMonitor.latest else { return false }
        return now().timeIntervalSince(sample.timestamp) < Self.heartRateFreshness
    }

    /// Names the heart rate shown while the run records, such as the strap
    /// or "AirPods Pro". Nil once the reading is stale.
    func heartRateSourceLabel(at date: Date) -> String? {
        guard isRecording, let sample = latestHeartRate, let heartRateSource,
              date.timeIntervalSince(sample.timestamp) < Self.heartRateFreshness else { return nil }
        return heartRateSource.label
    }

    /// The strap's reading while it streams after a saved run: until Done,
    /// the strap drops or five minutes pass. Nil otherwise, when the summary
    /// falls back to the run's own heart rate.
    func liveHeartRate(at date: Date) -> Double? {
        guard phase == .finished, let endedAt = run?.endedAt,
              date.timeIntervalSince(endedAt) < Self.liveHeartRateWindow,
              heartRateMonitor.isConnected, let sample = heartRateMonitor.latest,
              date.timeIntervalSince(sample.timestamp) < Self.heartRateFreshness else { return nil }
        return sample.beatsPerMinute
    }

    /// Starts the cool-down when the strap is still connected and read the
    /// heart rate at the stop. Its readings never join the run.
    private func beginRecovery(_ run: RecordedRun) {
        guard heartRateMonitor.isConnected, let endedAt = run.endedAt,
              let measurement = HeartRateRecoveryMeasurement(run: run, stoppedAt: endedAt) else { return }
        recovery = measurement
        measuringRecoveryOf = run.id
        heartRateMonitor.onSample = { [weak self] in self?.recordRecovery($0) }
        recoveryTicker = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled, let self else { return }
                self.tickRecovery()
            }
        }
    }

    /// A strap reading during the cool-down.
    func recordRecovery(_ sample: RecordedRun.HeartRateSample) {
        guard isMeasuringRecovery, var measurement = recovery else { return }
        measurement.add(sample)
        recovery = measurement
        if measurement.isComplete { finishRecovery() }
    }

    /// Ends the cool-down when the strap dropped, and settles marks the
    /// clock passed without a reading.
    func tickRecovery() {
        guard isMeasuringRecovery, var measurement = recovery else { return }
        guard heartRateMonitor.isConnected else { return finishRecovery() }
        measurement.expire(at: now())
        recovery = measurement
        if measurement.isComplete { finishRecovery() }
    }

    /// Keeps what the cool-down measured with the run and sends it. Done,
    /// closing the recorder or the strap dropping ends it early with what
    /// it has.
    private func finishRecovery() {
        guard let id = measuringRecoveryOf else { return }
        measuringRecoveryOf = nil
        recoveryTicker?.cancel()
        recoveryTicker = nil
        heartRateMonitor.onSample = nil
        if let result = recovery?.result, var run, run.id == id {
            run.recovery = result
            self.run = run
            checkpoint(force: true)
        }
        if isUploading {
            uploadAgain = true
        } else {
            Task { await self.uploadPending() }
        }
    }

    /// Throws the run away: no Health workout, no upload.
    func discard() {
        guard let run, phase == .running || phase == .paused || isFailed else { return }
        location?.stop()
        engine?.discard()
        unbind()
        liveActivity.endAll()
        try? store(creating: false)?.remove(id: run.id)
        self.run = nil
        planSteps = []
        phase = .idle
    }

    /// Back to the start screen once a finished or failed run is dismissed.
    func reset() {
        guard !isRecording, phase != .starting, phase != .recovering else { return }
        finishRecovery()
        recovery = nil
        run = nil
        note = nil
        latestHeartRate = nil
        heartRateSource = nil
        plannedRun = nil
        completedWorkoutName = nil
        planSteps = []
        phase = .idle
    }

    private var isFailed: Bool {
        if case .failed = phase { return true }
        return false
    }

    private func fail(_ message: String) {
        phase = .failed(message)
    }

    private func logPlannedRun(_ slotID: String, run: RecordedRun) async -> Bool {
        let seconds = Int(run.movingSeconds.rounded())
        if let onScopedPlannedRunSaved {
            return await onScopedPlannedRunSaved(slotID, run.date, seconds, run.plannedSessionSlot ?? 0)
        }
        return await onPlannedRunSaved(slotID, run.date, seconds)
    }

    private func bind(engine: RunWorkoutEngine, location: RunLocationSource, altimeter: RunAltimeter) {
        self.engine = engine
        self.location = location
        self.altimeter = altimeter
        altitudeBase = nil
        warmLocation = nil
        engine.onMetrics = { [weak self] in self?.apply($0) }
        engine.onFailure = { [weak self] in self?.engineFailed($0) }
        location.onLocations = { [weak self] in self?.handle($0) }
        heartRateMonitor.onSample = { [weak self] in self?.record($0) }
        heartRateMonitor.connectSaved()
        altimeter.onAltitude = { [weak self] in self?.recordAltitude($0) }
        altimeter.start()
        let motion = makeMotion()
        self.motion = motion
        motionTrace = run?.motionTrace
        motion.onMotion = { [weak self] in self?.autoPauseDetector.add($0) }
        motion.onQuarterLevel = { [weak self] in self?.quarterLevel($0) }
        motion.onFootstep = { [weak self] in self?.footstep($0) }
        motion.start()
        RunRecorderControl.handler = { [weak self] id, action in
            await self?.control(recordingID: id, action: action) ?? false
        }
    }

    private func unbind() {
        engine?.onMetrics = nil
        engine?.onFailure = nil
        location?.onLocations = nil
        heartRateMonitor.onSample = nil
        altimeter?.stop()
        altimeter?.onAltitude = nil
        altimeter = nil
        altitudeBase = nil
        motion?.stop()
        motion?.onMotion = nil
        motion?.onQuarterLevel = nil
        motion?.onFootstep = nil
        motion = nil
        // A run recovered or finished from the Lock Screen, with the
        // recorder closed, lets the strap go.
        if !isOpen { heartRateMonitor.release() }
        engine = nil
        location = nil
        lastCheckpoint = nil
        lastActivityUpdate = nil
        gpsAccuracy = nil
        autoPauseDetector = RunAutoPause()
        lastSpeedFix = nil
        splits = nil
        planTicker?.cancel()
        planTicker = nil
        planHistory = []
        stepCountdown = RunStepCountdown()
        RunRecorderControl.handler = nil
    }

    /// The Health session died under the run. Keep what was recorded as a
    /// finished run so it still uploads.
    private func engineFailed(_ message: String) {
        guard phase == .running || phase == .paused, var run else { return }
        location?.stop()
        let endedAt = run.points.last?.timestamp ?? now()
        run.closePause(at: endedAt)
        run.endedAt = endedAt
        run.movingSeconds = builderMoving > 0 ? builderMoving : run.activeSeconds(at: endedAt)
        run.savedToHealth = false
        self.run = run
        unbind()
        liveActivity.endAll()
        checkpoint(force: true)
        note = message
        phase = .finished
        Task { await uploadPending() }
    }

    func apply(_ metrics: RunWorkoutMetrics) {
        guard var run else { return }
        if metrics.distanceMeters > 0 { run.distanceMeters = metrics.distanceMeters }
        if metrics.movingSeconds > 0 { builderMoving = metrics.movingSeconds }
        // Health's own heart rate (headphones or a watch) counts only while
        // the strap is quiet, so the two never mix in one run.
        if let sample = metrics.heartRate, sample.beatsPerMinute > 0, !strapStreaming,
           run.heartRates.last.map({ sample.timestamp > $0.timestamp }) ?? true {
            run.heartRates.append(sample)
            latestHeartRate = sample
            heartRateSource = .health(device: metrics.heartRateDevice)
        }
        self.run = run
        if phase == .running {
            announceSplitIfDue()
            advancePlan()
        }
        refreshLiveActivity()
    }

    /// A reading from the Bluetooth strap. The builder hands the same reading
    /// back later; the timestamp check keeps it from counting twice.
    func record(_ sample: RecordedRun.HeartRateSample) {
        guard phase == .running || phase == .paused, var run, sample.beatsPerMinute > 0,
              run.heartRates.last.map({ sample.timestamp > $0.timestamp }) ?? true else { return }
        run.heartRates.append(sample)
        latestHeartRate = sample
        heartRateSource = .strap(name: heartRateMonitor.saved?.name)
        self.run = run
        engine?.addHeartRate(sample)
    }

    /// A barometer reading. Readings while paused are kept, and the climb
    /// leaves them out, as the uploaded track leaves out paused GPS fixes.
    func recordAltitude(_ sample: RecordedRun.AltitudeSample) {
        guard phase == .running || phase == .paused, var run, sample.meters.isFinite,
              sample.timestamp >= run.startedAt else { return }
        var altitudes = run.altitudes ?? []
        guard altitudes.last.map({ sample.timestamp > $0.timestamp }) ?? true else { return }
        let base = altitudeBase ?? (altitudes.last?.meters ?? 0) - sample.meters
        altitudeBase = base
        altitudes.append(.init(timestamp: sample.timestamp, meters: sample.meters + base))
        run.altitudes = altitudes
        self.run = run
    }

    func handle(_ locations: [CLLocation]) {
        if let last = locations.last {
            gpsAccuracy = last.horizontalAccuracy >= 0 ? last.horizontalAccuracy : nil
        }
        guard phase == .running || phase == .paused else { return }
        recordSpeeds(locations)
        // In order, so a pause or resume part-way through a batch keeps the
        // fixes run before it and drops only those taken while paused.
        var running: [CLLocation] = []
        for location in locations {
            if phase == .running { running.append(location) }
            guard let change = autoPause(after: location) else { continue }
            addRoute(running)
            running = []
            switch change {
            case .pause(let stopped): pause(auto: true, at: stopped)
            case .resume(let moving): resume(at: moving)
            }
        }
        addRoute(running)
    }

    /// A quarter-second motion level: kept for tuning, and while the run is
    /// moving, a pause as soon as the footfalls stop (P4), without waiting
    /// for the next GPS fix.
    private func quarterLevel(_ sample: RunMotionSample) {
        autoPauseDetector.addQuarterLevel(sample)
        trace(sample)
        guard autoPauses, phase == .running, let run, sample.timestamp >= run.startedAt,
              case .pause(let stopped)? = autoPauseDetector.footstepPause(at: sample.timestamp) else { return }
        pause(auto: true, at: stopped)
    }

    private func footstep(_ step: RunFootstep) {
        autoPauseDetector.add(step)
        guard let run, step.timestamp >= run.startedAt else { return }
        var trace = motionTrace ?? .init(start: run.startedAt)
        let ms = Int((step.timestamp.timeIntervalSince(trace.start) * 1000).rounded())
        guard trace.stepMs.count < RecordingDiagnostics.maximumFootsteps,
              ms >= (trace.stepMs.last ?? 0) else { return }
        trace.stepMs.append(ms)
        trace.stepMg.append(RecordingDiagnostics.milliG(step.peak))
        motionTrace = trace
    }

    private func trace(_ sample: RunMotionSample) {
        guard let run, sample.timestamp >= run.startedAt else { return }
        var trace = motionTrace ?? .init(start: run.startedAt)
        let slot = Int((sample.timestamp.timeIntervalSince(trace.start) / RunFootstepDetector.quarter).rounded())
        guard slot >= trace.levelMg.count, slot < RecordingDiagnostics.maximumQuarterLevels else { return }
        trace.levelMg.append(contentsOf: [Int?](repeating: nil, count: slot - trace.levelMg.count))
        trace.levelMg.append(RecordingDiagnostics.milliG(sample.level))
        motionTrace = trace
    }

    /// Keeps each fix's speed reading, running or paused, for diagnosing a
    /// pause after the run uploads (P5(e)). Fixes from before the start,
    /// without an accuracy, or not newer than the last are skipped.
    private func recordSpeeds(_ locations: [CLLocation]) {
        guard var run else { return }
        var speeds = run.speeds ?? []
        for location in locations {
            guard speeds.count < RecordingDiagnostics.maximumFixes,
                  location.timestamp >= run.startedAt, location.horizontalAccuracy >= 0,
                  speeds.last.map({ location.timestamp > $0.timestamp }) ?? true else { continue }
            speeds.append(.init(timestamp: location.timestamp,
                                metersPerSecond: location.speed >= 0 ? location.speed : nil,
                                horizontalAccuracy: location.horizontalAccuracy,
                                motion: autoPauseDetector.motionLevel(at: location.timestamp)))
        }
        run.speeds = speeds
        self.run = run
    }

    private func addRoute(_ locations: [CLLocation]) {
        guard !locations.isEmpty, var run else { return }
        var accepted: [CLLocation] = []
        for location in locations {
            let point = RecordedRun.RoutePoint(location)
            guard RunLocationFilter.accepts(point, after: run.points.last, startedAt: run.startedAt) else {
                continue
            }
            run.points.append(point)
            accepted.append(location)
        }
        guard !accepted.isEmpty else { return }
        self.run = run
        engine?.addRoute(accepted)
        advancePlan()
        checkpoint()
        refreshLiveActivity()
    }

    // MARK: - Following a planned run

    /// Reads the steps a run follows and starts moving through them.
    private func follow(_ run: RecordedRun) {
        planSteps = run.plan.flatMap { RunPlan(json: $0.runSteps) }?.expandedSteps ?? []
        planHistory = []
        targetCoach = RunTargetCoach()
        stepCountdown = RunStepCountdown()
        planTicker?.cancel()
        planTicker = nil
        guard !planSteps.isEmpty else { return }
        planTicker = Task { [weak self] in
            while !Task.isCancelled {
                let wait = self?.nextPlanTick() ?? 1
                try? await Task.sleep(for: .seconds(wait))
                guard !Task.isCancelled else { return }
                self?.advancePlan()
            }
        }
    }

    /// The step the run is on, and the progress through it. Nil without a
    /// plan or once the plan is done.
    var currentPlanStep: RunPlan.ExpandedStep? {
        guard let index = run?.plan?.progress.stepIndex, planSteps.indices.contains(index) else { return nil }
        return planSteps[index]
    }

    /// Seconds until the plan ticker should look again: just past the
    /// current timed step's next countdown second or its end, and at most a
    /// second.
    private func nextPlanTick() -> Double {
        guard phase == .running, let run, let progress = run.plan?.progress,
              let duration = currentPlanStep?.step.durationSeconds else { return 1 }
        let left = progress.stepStartSeconds + Double(duration) - run.activeSeconds(at: now())
        return RunStepCountdown.wait(secondsLeft: left)
    }

    /// Ends every step the run has finished, by moving time or distance.
    func advancePlan() {
        guard phase == .running, var run, var following = run.plan, !planSteps.isEmpty else { return }
        let before = following.progress
        let stepEnded = following.progress.advance(planSteps, movingSeconds: run.activeSeconds(at: now()),
                                                   meters: run.distanceMeters)
        if following.progress != before {
            run.plan = following
            self.run = run
        }
        if stepEnded {
            planHistory.append(before)
            if planHistory.count > 50 { planHistory.removeFirst() }
            checkpoint(force: true)
            announceStep()
            refreshLiveActivity(force: true)
        } else {
            countDownStep()
            coachTarget()
        }
    }

    /// Beeps on each of a timed step's last three seconds; the next step's
    /// announcement follows at its end.
    private func countDownStep() {
        guard let run, let progress = run.plan?.progress, let step = currentPlanStep else { return }
        let elapsed = run.activeSeconds(at: now()) - progress.stepStartSeconds
        guard stepCountdown.beep(stepIndex: progress.stepIndex, step: step.step,
                                 stepStartSeconds: progress.stepStartSeconds, elapsed: elapsed) != nil else { return }
        beep()
    }

    /// A pause dated back to its fix gives back moving time, possibly time
    /// the countdown already beeped, so the beeps from there on come again
    /// when the runner sets off.
    private func rewindCountdown() {
        guard let run, let progress = run.plan?.progress, let step = currentPlanStep,
              let duration = step.step.durationSeconds else { return }
        let left = progress.stepStartSeconds + Double(duration) - run.activeSeconds(at: now())
        stepCountdown.rewind(stepIndex: progress.stepIndex, stepStartSeconds: progress.stepStartSeconds,
                             secondsLeft: left)
    }

    /// Says the step the run is now on, or that the plan is done, and starts    /// Says the step the run is now on, or that the plan is done, and starts
    /// watching the new step's target.
    private func announceStep() {
        guard let run, run.plan != nil, !planSteps.isEmpty else { return }
        targetCoach.startStep(at: run.activeSeconds(at: now()))
        if let step = currentPlanStep {
            speak(RunPlanFormat.spoken(step, unit: unit), urgent: true)
        } else {
            speak("Plan complete. Keep going or end the run.", urgent: true)
        }
    }

    /// Speaks when pace or heart rate leaves the step's target or comes back.
    private func coachTarget() {
        guard phase == .running, let run, let progress = run.plan?.progress,
              let target = currentPlanStep?.step.target else { return }
        let time = now()
        let moving = run.activeSeconds(at: time)
        let value = targetValue(target, at: time)
        if let cue = targetCoach.update(target: target, value: value,
                                        stepSeconds: moving - progress.stepStartSeconds, movingSeconds: moving) {
            speak(cue)
        }
    }

    /// What a step's target judges: the fresh pace in seconds per km, or
    /// the heart rate averaged over the cue window.
    func targetValue(_ target: RunPlan.Target?, at time: Date) -> Double? {
        guard let run, let target else { return nil }
        switch target {
        case .pace:
            return RunPace.fresh(run, at: time, unit: .kilometers)
        case .heartRate:
            let recent = run.heartRates.filter { time.timeIntervalSince($0.timestamp) <= Self.heartRateWindow }
            return recent.isEmpty ? nil : recent.map(\.beatsPerMinute).reduce(0, +) / Double(recent.count)
        }
    }

    /// The lap the run is in (P8): the planned step, or once there's none,
    /// the next whole mile or kilometer.
    func lapStatus(at time: Date) -> RunLapStatus? {
        guard let run else { return nil }
        let moving = run.activeSeconds(at: time)
        if let progress = run.plan?.progress,
           let step = RunLapStatus.step(planSteps, progress: progress, movingSeconds: moving,
                                        meters: run.distanceMeters, unit: unit) {
            return step
        }
        return .split(meters: run.distanceMeters, movingSeconds: moving, unit: unit)
    }

    /// The member moves on to the next step before this one is done.
    func skipPlanStep() {
        guard phase == .running || phase == .paused, var run, var following = run.plan,
              !following.progress.isComplete(planSteps) else { return }
        following.progress.skip(planSteps, movingSeconds: run.activeSeconds(at: now()), meters: run.distanceMeters)
        run.plan = following
        self.run = run
        // A skip is the member's choice; a later pause never undoes it.
        planHistory = []
        checkpoint(force: true)
        announceStep()
        refreshLiveActivity(force: true)
    }

    /// A pause dated back to the fix that triggered it removes moving time
    /// the plan may already have counted. Undo any step that started after
    /// the run's corrected moving time; the run's next update ends it again
    /// if its distance was really done.
    private func reconcilePlan() {
        guard var run, var following = run.plan else { return }
        let moving = run.activeSeconds(at: now())
        var progress = following.progress
        while progress.stepStartSeconds > moving, let previous = planHistory.popLast() {
            progress = previous
        }
        if let last = progress.lastSeconds, last > moving { progress.lastSeconds = moving }
        guard progress != following.progress else { return }
        let stepUndone = progress.stepIndex != following.progress.stepIndex
        following.progress = progress
        run.plan = following
        self.run = run
        if stepUndone { targetCoach.startStep(at: moving) }
    }

    // MARK: - Lock Screen and splits

    /// What the Live Activity shows now: the clock start shifted by every
    /// pause, or the frozen time while paused.
    func liveActivityState() -> RunActivityAttributes.ContentState? {
        guard let run else { return nil }
        let time = now()
        let moving = run.activeSeconds(at: time)
        let lap = lapStatus(at: time)
        var heartRate: Double?
        if lap?.isHeartRateTarget == true { heartRate = targetValue(lap?.target, at: time) }
        return .init(clockStart: time.addingTimeInterval(-moving),
                     pausedSeconds: phase == .paused ? moving : nil,
                     meters: run.distanceMeters,
                     currentPace: RunPace.fresh(run, at: time, unit: unit),
                     unit: unit,
                     lap: lap?.activityLap(value: targetValue(lap?.target, at: time), unit: unit),
                     heartRate: heartRate)
    }

    private func refreshLiveActivity(force: Bool = false) {
        guard phase == .running || phase == .paused, let run, let state = liveActivityState() else { return }
        let time = now()
        if !force, let lastActivityUpdate,
           time.timeIntervalSince(lastActivityUpdate) < Self.liveActivityInterval { return }
        lastActivityUpdate = time
        liveActivity.show(recordingID: run.uploadID, state: state)
    }

    /// Keeps counting splits while announcements are off, so turning them on
    /// mid-run speaks only the next one.
    private func announceSplitIfDue() {
        guard let run, var tracker = splits else { return }
        let split = tracker.update(meters: run.distanceMeters, movingSeconds: run.activeSeconds(at: now()))
        splits = tracker
        guard let split else { return }
        speak(split.spokenText)
    }

    /// Spoken only while announcements are on.
    private func speak(_ text: String, urgent: Bool = false) {
        guard announcesSplits else { return }
        if speaker == nil { speaker = makeSpeaker() }
        speaker?.speak(text, urgent: urgent)
    }

    /// A countdown beep, only while announcements are on, like the speech.
    private func beep() {
        guard announcesSplits else { return }
        if speaker == nil { speaker = makeSpeaker() }
        speaker?.beep()
    }

    /// A Live Activity button. Only the run being recorded answers; a
    /// repeated tap that already happened counts as done.
    func control(recordingID: String, action: String) async -> Bool {
        guard let run, run.uploadID == recordingID,
              let action = RunRecorderControlIntent.Action(rawValue: action) else { return false }
        switch action {
        case .pause:
            if phase == .running { pause() }
            return phase == .paused
        case .resume:
            if phase == .paused { resume() }
            return phase == .running
        case .finish:
            if phase == .running || phase == .paused { await end() }
            return phase == .finished
        }
    }

    // MARK: - Recovery and upload

    /// On launch: reattach a run whose Health session survived, or finish one
    /// that didn't from its last checkpoint. Then send anything waiting.
    /// Returns true when a run is recording again.
    @discardableResult
    func recover() async -> Bool {
        guard phase == .idle else {
            await uploadPending()
            return false
        }
        guard let store = store(creating: false), let unfinished = try? store.unfinished() else {
            // Nothing is recording, so any run activity is left over.
            liveActivity.endAll()
            await uploadPending()
            return false
        }
        phase = .recovering
        if let engine = makeEngine(),
           let state = await engine.recover(route: unfinished.points.map(Self.location(from:))) {
            let location = warmLocation ?? makeLocation()
            var run = unfinished
            if state == .running { run.closePause(at: now()) }
            if state == .paused && !run.isPaused { run.pauses.append(.init(start: now(), end: nil)) }
            self.run = run
            bind(engine: engine, location: location, altimeter: makeAltimeter())
            follow(run)
            splits = RunSplitTracker(unit: unit, meters: run.distanceMeters,
                                     movingSeconds: run.activeSeconds(at: now()))
            phase = state == .paused ? .paused : .running
            checkpoint(force: true)
            refreshLiveActivity(force: true)
            location.start()
            return true
        }
        liveActivity.endAll()
        var finished = unfinished
        let endedAt = max(finished.points.last?.timestamp ?? finished.startedAt,
                          finished.pauses.last?.start ?? finished.startedAt)
        finished.closePause(at: endedAt)
        finished.endedAt = endedAt
        if finished.movingSeconds <= 0 { finished.movingSeconds = finished.activeSeconds(at: endedAt) }
        // Its Health session didn't survive, so this iPhone holds the only copy.
        finished.savedToHealth = false
        if finished.points.isEmpty && finished.distanceMeters < 1 {
            try? store.remove(id: finished.id)
        } else {
            try? store.save(finished)
        }
        phase = .idle
        await uploadPending()
        return false
    }

    func uploadPending() async {
        guard !isUploading else { return }
        isUploading = true
        defer { isUploading = false }
        repeat {
            uploadAgain = false
            await uploadOnce()
        } while uploadAgain
    }

    private func uploadOnce() async {
        // A run whose cool-down is still measured waits for it.
        let waiting = Set([measuringRecoveryOf].compactMap { $0 })
        guard let store = store(creating: false),
              let pending = try? store.pendingUploads().filter({ !waiting.contains($0.id) }),
              !pending.isEmpty else { return }
        guard let jwt = jwt() else {
            uploadStatus = .waiting
            return
        }
        uploadStatus = .uploading
        do {
            let summary = try await RunRecordingUploader.uploadPending(
                store: store, api: api, jwt: jwt, waiting: waiting)
            if summary.unauthorized { onUnauthorized() }
            if !summary.uploaded.isEmpty { onUploaded() }
            if !summary.failed.isEmpty {
                let onlyIntervals = Set(summary.failed).isSubset(of: summary.keptAwaitingIntervals)
                uploadStatus = onlyIntervals ? .waitingForIntervals : .waiting
            } else if summary.uploaded.isEmpty && !summary.notConnected.isEmpty {
                uploadStatus = .notConnected
            } else if !summary.uploaded.isEmpty && Set(summary.uploaded).isSubset(of: summary.keptWithoutIntervals) {
                uploadStatus = .keptInTresFort
            } else {
                uploadStatus = .uploaded
            }
        } catch {
            uploadStatus = .waiting
        }
    }

    private static func location(from point: RecordedRun.RoutePoint) -> CLLocation {
        CLLocation(
            coordinate: CLLocationCoordinate2D(latitude: point.latitude, longitude: point.longitude),
            altitude: point.altitude ?? 0,
            horizontalAccuracy: point.horizontalAccuracy,
            verticalAccuracy: point.altitude == nil ? -1 : 10,
            timestamp: point.timestamp)
    }
}
