import AVFoundation
import UIKit
import XCTest
@testable import TresFort

/// Straight to Instagram Stories and the animated story
/// (docs/plans/share-cards P1): hidden without a Meta app ID, the layers
/// Instagram reads, the sticker cut to its own size, the count-up that
/// keeps the card's shape, and a playable story video.
@MainActor
final class InstagramStoryTests: XCTestCase {
    private let source = ShareCardSource(
        id: "a1", title: "Tempo run", date: "2026-12-13", kind: "run", meters: 8_079, seconds: 2_321,
        averageHeartRate: 158,
        route: [(0...20).map { ShareCardSource.Point(latitude: 45.0 + Double($0) * 0.0005, longitude: -122.0 + Double($0 % 5) * 0.0003) }],
        attribution: nil)

    func testInstagramStaysHiddenWithoutAMetaAppID() {
        XCTAssertFalse(InstagramStories.isConfigured(""))
        XCTAssertFalse(InstagramStories.isConfigured("12a4"))
        XCTAssertFalse(InstagramStories.isConfigured("１２３"))
        XCTAssertTrue(InstagramStories.isConfigured("1234567890"))
        XCTAssertNil(InstagramStories.url(appID: ""))
        XCTAssertEqual(InstagramStories.url(appID: "1234567890")?.absoluteString,
                       "instagram-stories://share?source_application=1234567890")
        // The shipped build has no app ID until the owner's Meta app exists.
        if !InstagramStories.isConfigured(InstagramStories.appID) {
            XCTAssertFalse(InstagramStories.isAvailable)
        }
    }

    func testPasteboardItemCarriesTheLayersAndTheLink() {
        let link = URL(string: "https://apps.apple.com/app/id6772375823")!
        let sticker = Data([1, 2, 3])
        let colors = InstagramStories.pasteboardItem(
            background: .colors(top: InstagramStories.navyHex, bottom: InstagramStories.navyHex),
            sticker: sticker, link: link)
        XCTAssertEqual(colors[InstagramStories.Key.stickerImage] as? Data, sticker)
        XCTAssertEqual(colors[InstagramStories.Key.backgroundTopColor] as? String, "#15273E")
        XCTAssertEqual(colors[InstagramStories.Key.backgroundBottomColor] as? String, "#15273E")
        XCTAssertEqual(colors["public.utf8-plain-text"] as? String, link.absoluteString)
        XCTAssertEqual(colors["public.url"] as? URL, link)

        let video = InstagramStories.pasteboardItem(background: .video(Data([9])), sticker: nil, link: nil)
        XCTAssertEqual(Set(video.keys), [InstagramStories.Key.backgroundVideo])

        let photo = InstagramStories.pasteboardItem(background: .image(Data([7])), sticker: sticker, link: nil)
        XCTAssertEqual(Set(photo.keys), [InstagramStories.Key.backgroundImage, InstagramStories.Key.stickerImage])
    }

    func testStickerKeepsTheInkTheFullCardWouldUse() {
        let onNavy = ShareCardOptions(background: .navy, ink: .navy).sticker(hasPhoto: false)
        XCTAssertEqual(onNavy.background, .clear)
        XCTAssertEqual(onNavy.ink, .white)
        let onPhoto = ShareCardOptions(background: .photo, ink: .navy).sticker(hasPhoto: true)
        XCTAssertEqual(onPhoto.ink, .navy)
    }

    func testStickerAloneIsCutToItsOwnSize() throws {
        for layout in ShareCardLayout.allCases {
            let data = try XCTUnwrap(ShareCardRenderer.stickerPNG(
                source: source, options: ShareCardOptions(layout: layout), unit: .miles, hasPhoto: false))
            let image = try XCTUnwrap(UIImage(data: data)?.cgImage)
            XCTAssertLessThan(image.height, 1_200, "\(layout)")
            XCTAssertGreaterThan(image.width, 300, "\(layout)")
            XCTAssertLessThanOrEqual(image.width, 1_300, "\(layout)")
            XCTAssertTrue([.premultipliedLast, .premultipliedFirst, .last, .first].contains(image.alphaInfo),
                          "\(layout) keeps transparency")
        }
    }

    func testCountUpKeepsTheCardsShape() {
        let end = ShareCardStats(source, unit: .miles, showHeartRate: true)
        let start = ShareCardStats(source, unit: .miles, showHeartRate: true, progress: 0)
        let half = ShareCardStats(source, unit: .miles, showHeartRate: true, progress: 0.5)
        XCTAssertEqual(start.headline, .init(label: "Distance", value: "0.00", unit: "mi"))
        XCTAssertEqual(half.headline.value, "2.51")
        XCTAssertEqual(start.figures.map(\.label), end.figures.map(\.label))
        XCTAssertEqual(start.figures[0].value, "0:00")
        // Pace and heart rate read as they end, from the first frame.
        XCTAssertEqual(start.figures[1], end.figures[1])
        XCTAssertEqual(start.figures[2], end.figures[2])
        XCTAssertEqual(ShareCardStats(source, unit: .miles, showHeartRate: true, progress: 7), end)
    }

    func testStoryHoldsThenDrawsThenHolds() {
        let timing = ShareStoryVideo.Timing()
        XCTAssertEqual(ShareStoryVideo.progress(at: 0, timing: timing), 0)
        XCTAssertEqual(ShareStoryVideo.progress(at: timing.lead, timing: timing), 0)
        XCTAssertEqual(ShareStoryVideo.progress(at: timing.lead + timing.draw / 2, timing: timing), 0.5, accuracy: 1e-9)
        XCTAssertEqual(ShareStoryVideo.progress(at: timing.lead + timing.draw, timing: timing), 1)
        XCTAssertEqual(ShareStoryVideo.progress(at: timing.duration, timing: timing), 1)
        var previous = 0.0
        for step in 0...60 {
            let value = ShareStoryVideo.progress(at: Double(step) / 10, timing: timing)
            XCTAssertGreaterThanOrEqual(value, previous)
            previous = value
        }
        XCTAssertEqual(timing.frameCount, 180)
        XCTAssertLessThanOrEqual(timing.duration, 20, "Instagram's longest story background")
    }

    func testAnimatedStoryIsAStoryVideo() async throws {
        let timing = ShareStoryVideo.Timing(duration: 0.5, framesPerSecond: 10, lead: 0.1, draw: 0.2)
        let url = try await ShareStoryVideo.write(source: source, options: ShareCardOptions(background: .clear),
                                                  unit: .miles, photo: nil, timing: timing)
        defer { ShareStoryVideo.discard(url) }
        XCTAssertEqual(url.pathExtension, "mp4")
        let asset = AVURLAsset(url: url)
        let tracks = try await asset.loadTracks(withMediaType: .video)
        let track = try XCTUnwrap(tracks.first)
        let size = try await track.load(.naturalSize)
        XCTAssertEqual(size.width, 1_080)
        XCTAssertEqual(size.height, 1_920)
        let duration = try await asset.load(.duration)
        XCTAssertEqual(duration.seconds, 0.5, accuracy: 0.15)
    }
}
