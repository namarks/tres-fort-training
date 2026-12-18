import AVFoundation
import CoreVideo
import UIKit

/// The animated story (docs/plans/share-cards P1): the card as a short
/// video in which the route draws itself and the distance and time count
/// up, then hold. Made on the iPhone from the same view as the still card,
/// as an H.264 .mp4 inside Instagram's limits for a story background
/// (1080p, at most 20 seconds).
enum ShareStoryVideo {
    struct Timing: Equatable {
        var duration: Double = 6
        var framesPerSecond: Int = 30
        /// Held at zero before the line starts drawing.
        var lead: Double = 0.4
        /// How long the line takes to draw.
        var draw: Double = 3.2

        var frameCount: Int { max(1, Int((duration * Double(framesPerSecond)).rounded())) }
    }

    /// How far the story has played at `time` seconds: zero through the
    /// lead, eased to one over the draw, then held at one.
    static func progress(at time: Double, timing: Timing = Timing()) -> Double {
        guard timing.draw > 0 else { return 1 }
        let t = (time - timing.lead) / timing.draw
        if !(t > 0) { return 0 }
        if t >= 1 { return 1 }
        return t < 0.5 ? 4 * t * t * t : 1 - pow(-2 * t + 2, 3) / 2
    }

    enum Failure: Error {
        case writer
        case frame
    }

    /// Writes the story to a new folder in the temporary directory and
    /// returns the file. A clear background plays on navy.
    @MainActor
    static func write(source: ShareCardSource, options: ShareCardOptions, unit: RunDistanceUnit,
                      photo: UIImage?, timing: Timing = Timing()) async throws -> URL {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("share-story-" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appendingPathComponent("Tres Fort story.mp4")
        do {
            try await encode(to: url, source: source, options: options, unit: unit, photo: photo, timing: timing)
            return url
        } catch {
            try? FileManager.default.removeItem(at: folder)
            throw error
        }
    }

    /// Removes a story written by `write`, with its folder.
    static func discard(_ url: URL) {
        try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
    }

    @MainActor
    private static func encode(to url: URL, source: ShareCardSource, options: ShareCardOptions,
                               unit: RunDistanceUnit, photo: UIImage?, timing: Timing) async throws {
        let width = Int(ShareStickerView.size.width * 3), height = Int(ShareStickerView.size.height * 3)
        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: 8_000_000,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
            ],
        ])
        input.expectsMediaDataInRealTime = false
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: width,
            kCVPixelBufferHeightKey as String: height,
        ])
        guard writer.canAdd(input) else { throw Failure.writer }
        writer.add(input)
        guard writer.startWriting() else { throw writer.error ?? Failure.writer }
        writer.startSession(atSourceTime: .zero)

        // The lead and the hold repeat one picture, so it is drawn once.
        var last: (progress: Double, buffer: CVPixelBuffer)?
        for index in 0..<timing.frameCount {
            let shown = Self.progress(at: Double(index) / Double(timing.framesPerSecond), timing: timing)
            let buffer: CVPixelBuffer
            if let last, last.progress == shown {
                buffer = last.buffer
            } else {
                guard let image = ShareCardRenderer.frame(source: source, options: options, unit: unit,
                                                          photo: photo, progress: shown),
                      let made = pixelBuffer(image, pool: adaptor.pixelBufferPool, width: width, height: height)
                else {
                    writer.cancelWriting()
                    throw Failure.frame
                }
                buffer = made
                last = (shown, made)
            }
            while !input.isReadyForMoreMediaData {
                // A writer that failed (a full disk, say) never gets ready again.
                guard writer.status == .writing else {
                    writer.cancelWriting()
                    throw writer.error ?? Failure.writer
                }
                try await Task.sleep(nanoseconds: 5_000_000)
            }
            let time = CMTime(value: CMTimeValue(index), timescale: CMTimeScale(timing.framesPerSecond))
            guard adaptor.append(buffer, withPresentationTime: time) else {
                writer.cancelWriting()
                throw writer.error ?? Failure.writer
            }
            // Lets the sheet's progress spinner turn between frames.
            await Task.yield()
        }
        input.markAsFinished()
        await writer.finishWriting()
        guard writer.status == .completed else { throw writer.error ?? Failure.writer }
    }

    private static func pixelBuffer(_ image: CGImage, pool: CVPixelBufferPool?, width: Int, height: Int) -> CVPixelBuffer? {
        var made: CVPixelBuffer?
        if let pool {
            CVPixelBufferPoolCreatePixelBuffer(nil, pool, &made)
        }
        if made == nil {
            CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, [
                kCVPixelBufferCGImageCompatibilityKey: kCFBooleanTrue!,
                kCVPixelBufferCGBitmapContextCompatibilityKey: kCFBooleanTrue!,
            ] as CFDictionary, &made)
        }
        guard let buffer = made else { return nil }
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        guard let context = CGContext(
            data: CVPixelBufferGetBaseAddress(buffer), width: width, height: height, bitsPerComponent: 8,
            bytesPerRow: CVPixelBufferGetBytesPerRow(buffer),
            space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
        else { return nil }
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return buffer
    }
}
