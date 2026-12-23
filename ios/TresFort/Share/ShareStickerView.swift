import SwiftUI
import UIKit

enum ShareCardLayout: String, CaseIterable, Identifiable {
    /// A compact block low on the left, so the photo leads (the default).
    case corner
    /// The route and the numbers across the middle.
    case centered

    var id: String { rawValue }
    var title: String { self == .corner ? "Corner" : "Centered" }
}

enum ShareCardBackground: String, CaseIterable, Identifiable {
    /// The member's own photo behind the sticker.
    case photo
    /// The icon's navy, for when there is no photo.
    case navy
    /// No background: a sticker to place over a photo in another app.
    case clear

    var id: String { rawValue }
    var title: String {
        switch self {
        case .photo: "Photo"
        case .navy: "Navy"
        case .clear: "Clear"
        }
    }
}

enum ShareCardInk: String, CaseIterable, Identifiable {
    case white
    case navy

    var id: String { rawValue }
    var title: String { self == .white ? "White" : "Navy" }
}

struct ShareCardOptions: Equatable {
    var layout: ShareCardLayout = .corner
    var background: ShareCardBackground = .navy
    var ink: ShareCardInk = .white
    var hidesEnds = true
    var showsHeartRate = true
    /// The whole workout's numbers for a partly walked run, instead of its
    /// running part's (run-detail-charts P9).
    var wholeWorkout = false

    /// Navy ink would vanish on the navy background.
    func ink(hasPhoto: Bool) -> ShareCardInk {
        background == .navy || (background == .photo && !hasPhoto) ? .white : ink
    }

    /// The same card as a sticker alone: no background, in the ink the full
    /// card would use.
    func sticker(hasPhoto: Bool) -> ShareCardOptions {
        var out = self
        out.ink = ink(hasPhoto: hasPhoto)
        out.background = .clear
        return out
    }
}

/// A story share card at 360 × 640 points, rendered at 3x to 1080 × 1920.
/// It is a picture with fixed sizes, so its type doesn't follow Dynamic Type.
/// The mocks are `design/mock-kit/share-cards.mjs --round 2`.
struct ShareStickerView: View {
    static let size = CGSize(width: 360, height: 640)

    let source: ShareCardSource
    let options: ShareCardOptions
    let unit: RunDistanceUnit
    var photo: UIImage? = nil
    /// How far the animated story has played (0 to 1): the route draws on
    /// and the distance and time count up. A still card is 1.
    var progress: Double = 1
    /// Only the sticker itself, cut to its own size on a clear background,
    /// for Instagram's movable sticker layer.
    var cropped = false

    private var ink: ShareCardInk { options.ink(hasPhoto: photo != nil) }
    private var inkColor: Color { ink == .white ? BrandPalette.stickerWhite : BrandPalette.fortNavy }
    private var softColor: Color { inkColor.opacity(ink == .white ? 0.8 : 0.72) }
    private var shadowColor: Color { ink == .white ? BrandPalette.stickerShadow.opacity(0.45) : .clear }
    private var stats: ShareCardStats {
        ShareCardStats(options.wholeWorkout ? source : source.runningOnly, unit: unit, showHeartRate: options.showsHeartRate, progress: progress)
    }
    private var drawn: CGFloat { CGFloat(progress.isFinite ? min(max(progress, 0), 1) : 1) }
    private var route: [[ShareCardSource.Point]] {
        options.hidesEnds ? ShareRoute.trimmed(source.route, meters: ShareCard.trimMeters(unit)) : source.route
    }

    var body: some View {
        if cropped {
            sticker
                .padding(16)
                .fixedSize()
        } else {
            ZStack {
                background
                Group {
                    switch options.layout {
                    case .corner:
                        sticker
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
                            .padding(.horizontal, 24)
                            .padding(.bottom, 150)
                    case .centered:
                        sticker
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                            .padding(.top, 150)
                    }
                }
            }
            .frame(width: Self.size.width, height: Self.size.height)
            .clipped()
        }
    }

    /// The words, numbers, route and brand, without the background.
    private var sticker: some View {
        Group {
            switch options.layout {
            case .corner: corner
            case .centered: centered
            }
        }
        .foregroundStyle(inkColor)
        .shadow(color: shadowColor, radius: 3, x: 0, y: 1)
    }

    @ViewBuilder private var background: some View {
        switch options.background {
        case .photo:
            if let photo {
                Image(uiImage: photo)
                    .resizable()
                    .scaledToFill()
                    .frame(width: Self.size.width, height: Self.size.height)
                    .clipped()
            } else {
                BrandPalette.fortNavy
            }
        case .navy:
            BrandPalette.fortNavy
        case .clear:
            Color.clear
        }
    }

    /// Low on the left, clear of Instagram's reply bar.
    private var corner: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .bottom, spacing: 14) {
                let line = route
                if !line.isEmpty {
                    ShareRouteShape(segments: line)
                        .trim(from: 0, to: drawn)
                        .stroke(inkColor, style: StrokeStyle(lineWidth: 3, lineCap: .round, lineJoin: .round))
                        .frame(width: 78, height: 64)
                }
                VStack(alignment: .leading, spacing: 2) {
                    kicker(size: 9.5)
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        Text(verbatim: stats.headline.value).font(Theme.display(64))
                        if !stats.headline.unit.isEmpty {
                            Text(verbatim: stats.headline.unit.uppercased()).font(Theme.display(26))
                        }
                    }
                }
            }
            if !stats.figures.isEmpty {
                HStack(spacing: 18) {
                    ForEach(stats.figures, id: \.label) { figure in
                        Text(verbatim: [figure.value, figure.unit].filter { !$0.isEmpty }.joined(separator: " "))
                    }
                }
                .font(.system(size: 15, weight: .bold).monospacedDigit())
            }
            brand(size: 13)
                .padding(.top, 4)
            attribution
        }
    }

    /// The route and every number across the middle.
    private var centered: some View {
        VStack(spacing: 12) {
            let line = route
            if !line.isEmpty {
                ShareRouteShape(segments: line)
                    .trim(from: 0, to: drawn)
                    .stroke(inkColor, style: StrokeStyle(lineWidth: 4, lineCap: .round, lineJoin: .round))
                    .frame(width: 170, height: 120)
            }
            kicker(size: 11)
            HStack(alignment: .top, spacing: 22) {
                ForEach([stats.headline] + stats.figures, id: \.label) { figure in
                    VStack(spacing: 4) {
                        Text(verbatim: figure.label.uppercased())
                            .font(.system(size: 9, weight: .bold)).tracking(1.6)
                            .foregroundStyle(softColor)
                        Text(verbatim: [figure.value, figure.unit].filter { !$0.isEmpty }.joined(separator: " ").uppercased())
                            .font(Theme.display(32))
                    }
                }
            }
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            brand(size: 15)
                .padding(.top, 4)
            attribution
        }
        .padding(.horizontal, 20)
        .frame(width: Self.size.width)
    }

    private func kicker(size: CGFloat) -> some View {
        Text(verbatim: stats.kicker)
            .font(.system(size: size, weight: .bold)).tracking(1.8)
            .foregroundStyle(softColor)
            .lineLimit(1)
            .minimumScaleFactor(0.7)
    }

    private func brand(size: CGFloat) -> some View {
        HStack(spacing: 7) {
            ShareFortMark(gate: ink == .white ? BrandPalette.stickerWhite : BrandPalette.fortNavy)
                .frame(width: size, height: size * 1.29)
            Text(verbatim: "TRÈS FORT")
                .font(Theme.display(size + 4)).tracking(1.5)
        }
    }

    @ViewBuilder private var attribution: some View {
        if let text = source.attribution, !text.isEmpty {
            Text(verbatim: text)
                .font(.system(size: 10, weight: .medium))
                .foregroundStyle(softColor)
        }
    }
}

/// The route as a line, fitted into whatever frame it gets.
struct ShareRouteShape: Shape {
    let segments: [[ShareCardSource.Point]]

    func path(in rect: CGRect) -> Path {
        var path = Path()
        for segment in ShareRoute.fitted(segments, in: rect.size) {
            guard let first = segment.first else { continue }
            path.move(to: CGPoint(x: rect.minX + first.x, y: rect.minY + first.y))
            for point in segment.dropFirst() {
                path.addLine(to: CGPoint(x: rect.minX + point.x, y: rect.minY + point.y))
            }
        }
        return path
    }
}

/// The app icon's fort (docs/brand/app-icon.svg): orange, with its gate in
/// the ink color so it reads on any photo.
struct ShareFortMark: View {
    var gate: Color

    var body: some View {
        ZStack {
            FortBody().fill(BrandPalette.fortOrange)
            FortGate().fill(gate)
        }
        .aspectRatio(600.0 / 774.0, contentMode: .fit)
        .accessibilityHidden(true)
    }

    /// The fort's outline, in the icon's 600 × 774 box.
    private struct FortBody: Shape {
        func path(in rect: CGRect) -> Path {
            let sx = rect.width / 600, sy = rect.height / 774
            let points: [(CGFloat, CGFloat)] = [(0, 0), (130, 0), (130, 140), (241, 140), (241, 0), (359, 0),
                                                (359, 140), (470, 140), (470, 0), (600, 0), (600, 774), (0, 774)]
            var path = Path()
            path.addLines(points.map { CGPoint(x: rect.minX + $0.0 * sx, y: rect.minY + $0.1 * sy) })
            path.closeSubpath()
            return path
        }
    }

    /// The arched gate at the bottom middle.
    private struct FortGate: Shape {
        func path(in rect: CGRect) -> Path {
            let sx = rect.width / 600, sy = rect.height / 774
            var path = Path()
            path.move(to: CGPoint(x: rect.minX + 220 * sx, y: rect.minY + 774 * sy))
            path.addLine(to: CGPoint(x: rect.minX + 220 * sx, y: rect.minY + 590 * sy))
            path.addArc(center: CGPoint(x: rect.minX + 300 * sx, y: rect.minY + 590 * sy),
                        radius: 80 * sx, startAngle: .degrees(180), endAngle: .degrees(360), clockwise: false)
            path.addLine(to: CGPoint(x: rect.minX + 380 * sx, y: rect.minY + 774 * sy))
            path.closeSubpath()
            return path
        }
    }
}

/// Renders a card to the PNG that is shared or saved.
@MainActor
enum ShareCardRenderer {
    static func pngData(source: ShareCardSource, options: ShareCardOptions, unit: RunDistanceUnit,
                        photo: UIImage?) -> Data? {
        let renderer = ImageRenderer(content: ShareStickerView(source: source, options: options,
                                                               unit: unit, photo: photo))
        renderer.scale = 3
        renderer.proposedSize = ProposedViewSize(ShareStickerView.size)
        renderer.isOpaque = options.background != .clear
        return renderer.uiImage?.pngData()
    }

    /// The sticker alone, cut to its own size with a clear background, for
    /// Instagram's movable sticker layer.
    static func stickerPNG(source: ShareCardSource, options: ShareCardOptions, unit: RunDistanceUnit,
                           hasPhoto: Bool) -> Data? {
        let renderer = ImageRenderer(content: ShareStickerView(source: source, options: options.sticker(hasPhoto: hasPhoto),
                                                               unit: unit, cropped: true))
        renderer.scale = 3
        renderer.isOpaque = false
        return renderer.uiImage?.pngData()
    }

    /// One frame of the animated story, at 1080 × 1920.
    static func frame(source: ShareCardSource, options: ShareCardOptions, unit: RunDistanceUnit,
                      photo: UIImage?, progress: Double) -> CGImage? {
        var options = options
        if options.background == .clear { options.background = .navy }
        let renderer = ImageRenderer(content: ShareStickerView(source: source, options: options, unit: unit,
                                                               photo: photo, progress: progress))
        renderer.scale = 3
        renderer.proposedSize = ProposedViewSize(ShareStickerView.size)
        renderer.isOpaque = true
        return renderer.cgImage
    }

    /// The chosen photo upright and no larger than the card needs.
    static func prepared(_ image: UIImage, maxPixels: CGFloat = 2_400) -> UIImage {
        let longest = max(image.size.width, image.size.height) * image.scale
        let factor = min(1, maxPixels / max(longest, 1))
        let size = CGSize(width: image.size.width * image.scale * factor,
                          height: image.size.height * image.scale * factor)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
    }
}
