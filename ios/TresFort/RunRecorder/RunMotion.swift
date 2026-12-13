import CoreMotion
import Foundation

/// How much the phone is moving while a run records, from its accelerometer
/// (docs/plans/run-recorder P4). Steps shake the phone many times harder
/// than standing at a light does, wherever it's carried, which GPS speed
/// alone can't tell from a very slow walk. Auto-pause reads it.
struct RunMotionSample: Equatable {
    var timestamp: Date
    /// The RMS of the acceleration the user gave the phone (gravity removed)
    /// over the second before `timestamp`, in g.
    var level: Double
}

/// A footfall: a peak in the acceleration the user gave the phone (gravity
/// removed), the jolt each step sends through it. Running peaks well over
/// 1 g; a walk's are smaller, and handling a standing phone makes small ones.
struct RunFootstep: Equatable {
    var timestamp: Date
    /// The peak, in g.
    var peak: Double
}

/// A protocol so the recorder's own logic is tested without a phone.
@MainActor
protocol RunMotionSource: AnyObject {
    /// The once-a-second level.
    var onMotion: ((RunMotionSample) -> Void)? { get set }
    /// The level over each quarter second, for a quicker read of a stop.
    var onQuarterLevel: ((RunMotionSample) -> Void)? { get set }
    /// Every peak at or over `RunFootstepDetector.recordedPeak`.
    var onFootstep: ((RunFootstep) -> Void)? { get set }
    func start()
    func stop()
}

/// Finds footfalls in the accelerometer's readings, 25 a second, and sums
/// them into quarter-second levels (docs/plans/run-recorder P4). Pure, so it
/// is tested without a phone.
///
/// A footfall is a local peak in the acceleration's size at or over
/// `recordedPeak`, at least `minimumGap` after the last one: even a sprint
/// lands well under four steps a second. Auto-pause counts only those at or
/// over `RunAutoPause.footstepPeak`; the smaller ones are kept for tuning.
struct RunFootstepDetector {
    /// The smallest peak kept: about a standing phone being handled.
    static let recordedPeak = 0.15
    static let minimumGap: TimeInterval = 0.2
    static let quarter: TimeInterval = 0.25

    /// Readings carry seconds on their own clock (CoreMotion's uptime).
    private var before: (time: TimeInterval, g: Double)?
    private var last: (time: TimeInterval, g: Double)?
    private var lastPeak: TimeInterval?
    private var quarterStart: TimeInterval?
    private var sumOfSquares = 0.0
    private var count = 0

    enum Output: Equatable {
        case footstep(time: TimeInterval, peak: Double)
        case quarterLevel(time: TimeInterval, level: Double)
    }

    /// One reading: the size of the acceleration, in g.
    mutating func add(_ g: Double, at time: TimeInterval) -> [Output] {
        guard g.isFinite, g >= 0 else { return [] }
        var out: [Output] = []
        if let before, let last, time > last.time,
           last.g >= Self.recordedPeak, last.g >= before.g, last.g > g,
           lastPeak.map({ last.time - $0 >= Self.minimumGap }) ?? true {
            lastPeak = last.time
            out.append(.footstep(time: last.time, peak: last.g))
        }
        before = last
        last = (time, g)
        let start = quarterStart ?? time
        quarterStart = start
        sumOfSquares += g * g
        count += 1
        if time - start >= Self.quarter {
            out.append(.quarterLevel(time: time, level: (sumOfSquares / Double(count)).squareRoot()))
            quarterStart = time
            sumOfSquares = 0
            count = 0
        }
        return out
    }
}

/// CoreMotion's device motion, 25 readings a second, summed into one level a
/// second. Raw motion needs no permission and keeps coming with the phone
/// locked while the run's workout session keeps the app running.
@MainActor
final class AccelerometerRunMotion: RunMotionSource {
    var onMotion: ((RunMotionSample) -> Void)?
    var onQuarterLevel: ((RunMotionSample) -> Void)?
    var onFootstep: ((RunFootstep) -> Void)?

    static let readingsPerSecond = 25.0

    private let manager = CMMotionManager()
    private var running = false
    private var sumOfSquares = 0.0
    private var count = 0
    private var windowStart: TimeInterval?
    private var footsteps = RunFootstepDetector()

    func start() {
        guard !running, manager.isDeviceMotionAvailable else { return }
        running = true
        sumOfSquares = 0
        count = 0
        windowStart = nil
        footsteps = RunFootstepDetector()
        manager.deviceMotionUpdateInterval = 1 / Self.readingsPerSecond
        manager.startDeviceMotionUpdates(to: .main) { [weak self] motion, _ in
            guard let motion else { return }
            let a = motion.userAcceleration
            let squared = a.x * a.x + a.y * a.y + a.z * a.z
            // CoreMotion stamps readings in seconds since the device booted.
            let stamp = motion.timestamp
            MainActor.assumeIsolated { self?.add(squared, at: stamp) }
        }
    }

    /// A date for a reading stamped in seconds since the device booted.
    private func date(_ stamp: TimeInterval) -> Date {
        Date().addingTimeInterval(stamp - ProcessInfo.processInfo.systemUptime)
    }

    private func add(_ squared: Double, at stamp: TimeInterval) {
        guard running, squared.isFinite else { return }
        for output in footsteps.add(squared.squareRoot(), at: stamp) {
            switch output {
            case .footstep(let time, let peak):
                onFootstep?(RunFootstep(timestamp: date(time), peak: peak))
            case .quarterLevel(let time, let level):
                onQuarterLevel?(RunMotionSample(timestamp: date(time), level: level))
            }
        }
        let start = windowStart ?? stamp
        windowStart = start
        sumOfSquares += squared
        count += 1
        guard stamp - start >= 1, count > 0 else { return }
        let level = (sumOfSquares / Double(count)).squareRoot()
        let age = ProcessInfo.processInfo.systemUptime - stamp
        sumOfSquares = 0
        count = 0
        windowStart = stamp
        onMotion?(RunMotionSample(timestamp: Date().addingTimeInterval(-age), level: level))
    }

    func stop() {
        guard running else { return }
        running = false
        manager.stopDeviceMotionUpdates()
    }
}
