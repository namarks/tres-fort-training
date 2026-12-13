import CoreLocation
import Foundation

/// Decides when auto-pause pauses and resumes a run, one GPS fix at a time,
/// from GPS and the phone's motion (docs/plans/run-recorder P4).
///
/// GPS: the phone's speed reading lags a stop by a second or two, jumps
/// around while the runner stands still, and can be missing altogether,
/// while the fixes' positions stay put (the owner's 2026-11-10 light). So a
/// pause looks at the last three seconds of fixes as a whole: how far they
/// moved, and their typical (median) speed reading.
///
/// Motion: GPS alone can't tell a very slow walk from standing. On the
/// owner's 2026-11-12 intervals the speed reading dipped to 0.4 to 0.7 m/s
/// while he walked his recoveries, under the old 0.8 m/s line, and the run
/// paused twice mid-walk. Steps shake the phone; standing doesn't. So:
/// - while the phone shows steps, the run never pauses, unless it has just
///   gone quiet after running (below);
/// - once it has been still for two seconds, the run pauses at the first fix
///   whose speed reading is missing or under walking pace (0.8 m/s), unless
///   the fixes of the last two seconds still cover ground;
/// - without a clear motion reading (no accelerometer, or in between), GPS
///   must read under 0.4 m/s, which a walk didn't reach on that run.
///
/// The motion levels come from the owner's 2026-11-17 run: standing at a
/// light read 0.03 to 0.17 g, mostly under 0.1; walking a recovery with the
/// phone in hand read 0.18 to 0.3 g, a freer walk about 0.5 g, running 1.5 to
/// 3.5 g. Both stops there paused about four seconds after the phone went
/// still, because the still line (then 0.05 g) missed most standing seconds
/// and the speed reading takes three or four seconds to wind down from
/// running pace, or goes missing. Trusting the still phone and using GPS
/// only to veto a pause takes the pause to the first still second.
///
/// Standing still after running is quicker to see from the motion than from
/// GPS. On the owner's runs from 2026-11-26 to 2026-12-10 the speed reading
/// kept reading 2 to 4 m/s for three to seven seconds after the phone had
/// dropped from running levels (1 g and up) to standing ones (0.04 to
/// 0.17 g, as he handled the phone), so the pause came three to eight
/// seconds after the stop. Walking after running read 0.18 g and up. So,
/// within eight seconds of a running level, two seconds of levels
/// averaging at or under 0.17 g, a second apart, pause the run unless the
/// fixes of the last two seconds still cover ground, whatever the lagging
/// speed reading says. Replayed on those runs it pauses the stops from a
/// run one to four seconds sooner (seven where he shuffled before
/// stopping), and pauses nothing else.
///
/// Quicker still, from the footfalls (2026-12-13, the owner's choice after
/// the plots of his stops): the accelerometer reads 25 times a second, and
/// every running or walking step jolts the phone. With the run moving,
/// within eight seconds of a running level, no footfall of 0.3 g or more
/// for 1.2 seconds (more than two steps' time at a walk), and the last two
/// quarter-second levels at or under 0.2 g, pause the run at once, checked
/// four times a second rather than at the next GPS fix, unless the fixes of
/// the last two seconds still cover ground. That is about a second and a
/// half after the last step. The peak lines are first guesses from the
/// once-a-second levels; the run's diagnostics now keep every footfall
/// and quarter-second level to tune them. While the footfalls come in, a
/// resume needs one in the last second, so a lagging speed reading can't
/// resume a run that pauses this soon.
///
/// A resume needs every fix over an easy walk for two seconds, by its speed
/// reading or else by how far it moved from the fix before, or a single
/// such fix while the phone shows steps. A phone that stays quiet (levels
/// averaging at or under 0.17 g) never resumes the run, so neither a GPS
/// jump nor the lagging reading after a stop can.
struct RunAutoPause {
    /// Slower than walking pace (about 2.9 km/h), once the phone is still.
    static let pauseSpeed: CLLocationSpeed = 0.8
    /// Without a clear motion reading: slower than any walk on the owner's
    /// runs.
    static let gpsOnlyPauseSpeed: CLLocationSpeed = 0.4
    /// A pause looks at the fixes from this many seconds back.
    static let pauseWindow: TimeInterval = 3
    /// At least this many fixes, covering at least this long, before a
    /// pause: about three seconds of standing at GPS's one fix a second.
    static let pauseMinimumFixes = 3
    static let pauseMinimumSpan: TimeInterval = 2
    /// With the phone still, the fixes from the last two seconds, at least
    /// two a second apart, are enough.
    static let stillWindow: TimeInterval = 2
    static let stillMinimumFixes = 2
    static let stillMinimumSpan: TimeInterval = 1
    /// Faster than an easy walk for this long resumes.
    static let resumeSpeed: CLLocationSpeed = 1.4
    static let resumeDelay: TimeInterval = 2

    /// Motion reads over this many seconds before a fix, from at least two
    /// of the motion source's once-a-second levels.
    static let motionWindow: TimeInterval = 2
    static let motionMinimumSamples = 2
    /// Every level in the window at or under this: the phone is still.
    /// Standing with the phone in a pocket, armband or hand read 0.03 to
    /// 0.1 g on the owner's 2026-11-17 run, more while handling it.
    static let stillLevel = 0.1
    /// Every level at or over this: steps. A walk with the phone in hand
    /// read 0.18 g and up on that run, a run 1.5 g and up.
    static let stepsLevel = 0.15
    /// Levels averaging at or under this over the two seconds before a fix
    /// and the two before the second before it: the runner has stopped, if
    /// they were running moments ago. Standing after a run read 0.04 to
    /// 0.17 g on the owner's runs to 2026-12-10, walking 0.18 g and up.
    static let quietLevel = 0.17
    /// A level at or over this is running (1 g and up on the owner's runs,
    /// a walk at most about 0.5 g), and counts for `runningWindow` seconds.
    static let runningLevel = 0.8
    static let runningWindow: TimeInterval = 8
    /// A footfall at or over this counts as a step. Running peaks well over
    /// 1 g; a walk with the phone in hand (0.18 to 0.3 g a second) peaks
    /// higher than its level. Set low, so a weak step holds a pause off
    /// rather than a walk pausing.
    static let footstepPeak = 0.3
    /// No step for this long: neither running nor walking (a slow walk
    /// lands about two steps a second).
    static let footstepGap: TimeInterval = 1.2
    /// The last quarter-second levels at or under this, as well.
    static let quarterQuietLevel = 0.2
    static let quarterQuietCount = 2
    /// Without a quarter-second level this recent, the footfall rules are off.
    static let footstepFreshness: TimeInterval = 0.75

    enum Change: Equatable {
        /// Pause from this time: the fix that showed the stop. Not dated back
        /// further, so the clock agrees with the Health workout, whose
        /// session pauses only when told.
        case pause(at: Date)
        /// Resume from this time: the fix that showed the runner moving.
        case resume(at: Date)
    }

    enum Motion: Equatable { case still, steps, unclear }

    private var recent: [CLLocation] = []
    private var fastSince: Date?
    /// The last fix seen, so a fix without a speed reading can be timed by
    /// how far it moved.
    private var previous: CLLocation?
    /// The motion source's levels from the last few seconds.
    private var motionSamples: [RunMotionSample] = []
    /// The quarter-second levels and footfalls of the last few seconds.
    private var quarterLevels: [RunMotionSample] = []
    private var footsteps: [RunFootstep] = []

    /// Starts over, after any pause or resume. Motion readings are kept.
    mutating func reset() {
        recent = []
        fastSince = nil
    }

    /// A quarter-second level from the motion source.
    mutating func addQuarterLevel(_ sample: RunMotionSample) {
        guard sample.level.isFinite, sample.level >= 0 else { return }
        quarterLevels.append(sample)
        quarterLevels.sort { $0.timestamp < $1.timestamp }
        let latest = quarterLevels.last!.timestamp
        quarterLevels.removeAll { latest.timeIntervalSince($0.timestamp) > 10 }
    }

    /// A footfall from the motion source.
    mutating func add(_ footstep: RunFootstep) {
        guard footstep.peak.isFinite, footstep.peak >= Self.footstepPeak else { return }
        footsteps.append(footstep)
        footsteps.sort { $0.timestamp < $1.timestamp }
        let latest = footsteps.last!.timestamp
        footsteps.removeAll { latest.timeIntervalSince($0.timestamp) > 30 }
    }

    /// Whether quarter-second levels reach `time`, so the footfalls can be
    /// trusted: an absent step is only news while the readings come in.
    private func hasFootfallReadings(at time: Date) -> Bool {
        quarterLevels.contains {
            let age = time.timeIntervalSince($0.timestamp)
            return age >= -0.5 && age <= Self.footstepFreshness
        }
    }

    /// A step in the `window` seconds before `time`.
    private func stepped(within window: TimeInterval, of time: Date) -> Bool {
        footsteps.contains {
            let age = time.timeIntervalSince($0.timestamp)
            return age >= -0.5 && age < window
        }
    }

    /// Whether the footfalls show the runner has stopped at `time`: running
    /// moments ago, no step since, and the phone quiet.
    func footstepsStopped(at time: Date) -> Bool {
        guard hasFootfallReadings(at: time), !stepped(within: Self.footstepGap, of: time) else { return false }
        let latest = quarterLevels.filter { $0.timestamp <= time.addingTimeInterval(0.5) }.suffix(Self.quarterQuietCount)
        guard latest.count == Self.quarterQuietCount,
              latest.allSatisfy({ $0.level <= Self.quarterQuietLevel }) else { return false }
        return motionSamples.contains {
            let age = time.timeIntervalSince($0.timestamp)
            return age <= Self.runningWindow && age >= -0.5 && $0.level >= Self.runningLevel
        }
    }

    /// Checked as the motion comes in, four times a second, while the run
    /// is moving: a pause from the footfalls, unless the fixes of the last
    /// few seconds still cover ground.
    func footstepPause(at time: Date) -> Change? {
        guard footstepsStopped(at: time) else { return nil }
        // The fixes of about the last two seconds (a fix lands about once a
        // second, so allow half a second either side of that).
        let fixes = recent.filter {
            let age = time.timeIntervalSince($0.timestamp)
            return age >= 0 && age <= Self.stillWindow + 0.5
        }
        guard fixes.count >= Self.stillMinimumFixes, let first = fixes.first, let last = fixes.last,
              last.timestamp.timeIntervalSince(first.timestamp) >= Self.stillMinimumSpan,
              Self.speed(of: fixes, until: last.timestamp) < Self.resumeSpeed else { return nil }
        return .pause(at: time)
    }

    /// A level from the motion source.
    mutating func add(_ sample: RunMotionSample) {
        guard sample.level.isFinite, sample.level >= 0 else { return }
        motionSamples.append(sample)
        motionSamples.sort { $0.timestamp < $1.timestamp }
        let latest = motionSamples.last!.timestamp
        motionSamples.removeAll { latest.timeIntervalSince($0.timestamp) > 30 }
    }

    /// The motion levels read over the window before `time`. A level stamped
    /// up to half a second after the fix still counts, as the two clocks
    /// tick separately.
    private func motionWindow(at time: Date) -> [Double] {
        motionSamples.filter {
            let age = time.timeIntervalSince($0.timestamp)
            return age < Self.motionWindow && age >= -0.5
        }.map(\.level)
    }

    /// What the phone's motion says at `time`.
    func motion(at time: Date) -> Motion {
        let levels = motionWindow(at: time)
        guard levels.count >= Self.motionMinimumSamples else { return .unclear }
        if levels.allSatisfy({ $0 <= Self.stillLevel }) { return .still }
        if levels.allSatisfy({ $0 >= Self.stepsLevel }) { return .steps }
        return .unclear
    }

    /// The average motion level at `time`, kept with each fix for diagnosing
    /// a pause later; nil without a reading.
    func motionLevel(at time: Date) -> Double? {
        let levels = motionWindow(at: time)
        guard !levels.isEmpty else { return nil }
        return levels.reduce(0, +) / Double(levels.count)
    }

    /// Whether the levels before `time` average at or under the quiet line:
    /// standing, at most handling the phone.
    func quiet(at time: Date) -> Bool {
        let levels = motionWindow(at: time)
        guard levels.count >= Self.motionMinimumSamples else { return false }
        return levels.reduce(0, +) / Double(levels.count) <= Self.quietLevel
    }

    /// Whether the runner stopped running moments ago: a running level in
    /// the last few seconds, and the phone quiet since, by the average of
    /// the levels before `time` and before the second before it.
    func stoppedRunning(at time: Date) -> Bool {
        guard quiet(at: time), quiet(at: time.addingTimeInterval(-1)) else { return false }
        return motionSamples.contains {
            let age = time.timeIntervalSince($0.timestamp)
            return age <= Self.runningWindow && age >= -0.5 && $0.level >= Self.runningLevel
        }
    }

    /// A fix while the run is moving.
    mutating func running(_ location: CLLocation) -> Change? {
        previous = location
        fastSince = nil
        let time = location.timestamp
        recent.append(location)
        recent.removeAll { time.timeIntervalSince($0.timestamp) > Self.pauseWindow }
        if let change = footstepPause(at: time) { return change }
        let lastSeconds = recent.filter { time.timeIntervalSince($0.timestamp) <= Self.stillWindow }
        // Just stopped running: the speed reading lags by seconds, so only
        // the positions can veto.
        if stoppedRunning(at: time), lastSeconds.count >= Self.stillMinimumFixes,
           let first = lastSeconds.first, time.timeIntervalSince(first.timestamp) >= Self.stillMinimumSpan,
           Self.speed(of: lastSeconds, until: time) < Self.resumeSpeed {
            return .pause(at: time)
        }
        let phone = motion(at: time)
        // Steps mean the runner hasn't stopped, whatever GPS says.
        guard phone != .steps else { return nil }
        let still = phone == .still
        let fixes = still ? lastSeconds : recent
        let minimumFixes = still ? Self.stillMinimumFixes : Self.pauseMinimumFixes
        guard fixes.count >= minimumFixes, let first = fixes.first else { return nil }
        let span = time.timeIntervalSince(first.timestamp)
        guard span >= (still ? Self.stillMinimumSpan : Self.pauseMinimumSpan),
              // Not while the latest fix shows the runner off again.
              location.speed <= Self.resumeSpeed else { return nil }
        let moved = Self.speed(of: fixes, until: time)
        if still {
            // The speed reading lags a stop by seconds and often goes missing
            // as the runner stands, so only the latest one can veto, with
            // the positions.
            let stopped = location.speed < Self.pauseSpeed && moved < Self.resumeSpeed
            return stopped ? .pause(at: time) : nil
        }
        let threshold = Self.gpsOnlyPauseSpeed
        let readings = fixes.map { $0.speed }.filter { $0 >= 0 }
        let stopped = readings.count >= minimumFixes
            // A low reading while the fixes still cover ground isn't a stop.
            ? Self.median(readings) < threshold && moved < Self.resumeSpeed
            : moved < threshold
        return stopped ? .pause(at: time) : nil
    }

    /// A fix while auto-paused.
    mutating func paused(_ location: CLLocation) -> Change? {
        recent = []
        let time = location.timestamp
        var speed = location.speed
        if speed < 0 {
            guard let previous, time > previous.timestamp else {
                self.previous = location
                return nil
            }
            speed = location.distance(from: previous) / time.timeIntervalSince(previous.timestamp)
            // A jump faster than a sprinter is a bad fix, as the route
            // treats it, not the runner setting off.
            if speed > RunLocationFilter.maximumSpeed {
                fastSince = nil
                return nil
            }
        }
        previous = location
        // With footfalls coming in, setting off takes a step.
        if hasFootfallReadings(at: time), !stepped(within: 1, of: time) {
            fastSince = nil
            return nil
        }
        // A quiet phone hasn't set off, whatever the speed reading, which
        // can still read running pace seconds after the stop. Standing
        // levels of 0.15 to 0.17 g would otherwise read as steps.
        if quiet(at: time) {
            fastSince = nil
            return nil
        }
        switch motion(at: time) {
        case .still:
            // A still phone hasn't set off, whatever GPS says.
            fastSince = nil
            return nil
        case .steps where speed > Self.resumeSpeed:
            return .resume(at: time)
        default:
            break
        }
        fastSince = speed > Self.resumeSpeed ? fastSince ?? time : nil
        guard let fastSince, time.timeIntervalSince(fastSince) >= Self.resumeDelay else { return nil }
        return .resume(at: time)
    }

    /// How fast the fixes' positions moved, from the first fix to `time`.
    static func speed(of fixes: [CLLocation], until time: Date) -> Double {
        guard let first = fixes.first, time > first.timestamp else { return 0 }
        let meters = zip(fixes, fixes.dropFirst()).reduce(0.0) { $0 + $1.1.distance(from: $1.0) }
        return meters / time.timeIntervalSince(first.timestamp)
    }

    static func median(_ values: [Double]) -> Double {
        let sorted = values.sorted()
        guard !sorted.isEmpty else { return .nan }
        let middle = sorted.count / 2
        return sorted.count.isMultiple(of: 2) ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle]
    }
}
