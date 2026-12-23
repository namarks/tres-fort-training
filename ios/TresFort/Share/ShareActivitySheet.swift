import Photos
import PhotosUI
import SwiftUI
import UIKit

/// "Share" beside a finished activity: opens the share card sheet.
struct ShareActivityButton: View {
    enum Style { case link, recorder }

    let source: ShareCardSource
    var style: Style = .link
    @State private var presented = false

    var body: some View {
        Button {
            presented = true
        } label: {
            switch style {
            case .link:
                Label("Share", systemImage: "square.and.arrow.up")
                    .font(.footnote.weight(.semibold))
                    .frame(minHeight: 44)
            case .recorder:
                Label("Share", systemImage: "square.and.arrow.up")
                    .font(Theme.display(26))
                    .frame(maxWidth: .infinity, minHeight: 56)
            }
        }
        .modifier(ShareButtonLook(style: style))
        .accessibilityIdentifier("share.open." + source.id)
        .sheet(isPresented: $presented) {
            ShareActivitySheet(source: source) { presented = false }
        }
    }

    private struct ShareButtonLook: ViewModifier {
        let style: Style
        @ViewBuilder func body(content: Content) -> some View {
            switch style {
            case .link: content.buttonStyle(.plain).foregroundStyle(Theme.accent)
            case .recorder: content.buttonStyle(.bordered).tint(Theme.text)
            }
        }
    }
}

/// Make a story card from one activity: pick a layout and a background (your
/// photo, navy, or clear for a sticker), still or animated, then send it to
/// Instagram Stories, share or save it. The card is made on the iPhone;
/// nothing about the activity is uploaded.
struct ShareActivitySheet: View {
    let source: ShareCardSource
    var onClose: () -> Void

    @AppStorage(RunDistanceUnit.preferenceKey) private var unitRaw = RunDistanceUnit.miles.rawValue
    private var unit: RunDistanceUnit { RunDistanceUnit(rawValue: unitRaw) ?? .miles }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var options = ShareCardOptions()
    @State private var animated = false
    @State private var photoItem: PhotosPickerItem?
    @State private var photo: UIImage?
    @State private var payload: SharePayload?
    @State private var status: String?
    @State private var busy: String?
    @State private var instagram = false
    @State private var video: MadeVideo?

    private static let previewScale: CGFloat = 0.55
    private var hasRoute: Bool { source.route.contains { $0.count > 1 } }
    private var hasHeartRate: Bool {
        ((options.wholeWorkout ? source : source.runningOnly).averageHeartRate ?? 0) > 0
    }
    private var shownPhoto: UIImage? { options.background == .photo ? photo : nil }
    /// A video always has a background, so Clear is for still cards only.
    private var backgrounds: [ShareCardBackground] {
        animated ? ShareCardBackground.allCases.filter { $0 != .clear } : ShareCardBackground.allCases
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    preview
                    controls
                        // The video in the making keeps the choices it started with.
                        .disabled(busy != nil)
                    Text("For an Instagram Story, Tres Fort copies its link as you share. Paste it with Instagram’s Link sticker.")
                        .font(.footnote)
                        .foregroundStyle(Theme.muted)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("share.linkHint")
                }
                .padding(16)
                .readableColumn()
            }
            .safeAreaInset(edge: .bottom) { actions }
            .background(Theme.background)
            .navigationTitle("Share")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", action: onClose)
                        .accessibilityIdentifier("share.close")
                }
            }
        }
        .task { instagram = InstagramStories.isAvailable }
        .task(id: photoItem) { await loadPhoto() }
        .onChange(of: animated) { _, on in
            if on, options.background == .clear { options.background = .navy }
        }
        .onDisappear {
            if let video { ShareStoryVideo.discard(video.url) }
        }
        .sheet(item: $payload) { payload in
            ShareCardActivityView(items: payload.items)
                .presentationDetents([.medium, .large])
        }
    }

    private var preview: some View {
        let scale = Self.previewScale
        return ZStack(alignment: .topLeading) {
            if options.background == .clear {
                ShareCheckerboard()
            }
            Group {
                if animated && !reduceMotion {
                    // Plays the story on a loop, the way the video will.
                    TimelineView(.animation) { context in
                        let timing = ShareStoryVideo.Timing()
                        let time = context.date.timeIntervalSinceReferenceDate
                            .truncatingRemainder(dividingBy: timing.duration)
                        ShareStickerView(source: source, options: options, unit: unit, photo: shownPhoto,
                                         progress: ShareStoryVideo.progress(at: time, timing: timing))
                    }
                } else {
                    ShareStickerView(source: source, options: options, unit: unit, photo: shownPhoto)
                }
            }
            .scaleEffect(scale, anchor: .topLeading)
        }
        .frame(width: ShareStickerView.size.width * scale, height: ShareStickerView.size.height * scale,
               alignment: .topLeading)
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).stroke(Theme.surface2, lineWidth: 1))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(animated ? "Preview of the animated share card" : "Preview of the share card")
        .accessibilityIdentifier("share.preview")
    }

    private var controls: some View {
        VStack(alignment: .leading, spacing: 14) {
            // A partly walked run: its running part, or everything recorded.
            if source.running != nil {
                labeled("Numbers") {
                    Picker("Numbers", selection: $options.wholeWorkout) {
                        Text("Running").tag(false)
                        Text("Whole workout").tag(true)
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("share.numbers")
                }
            }
            labeled("Layout") {
                Picker("Layout", selection: $options.layout) {
                    ForEach(ShareCardLayout.allCases) { Text($0.title).tag($0) }
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("share.layout")
            }
            labeled("Background") {
                Picker("Background", selection: $options.background) {
                    ForEach(backgrounds) { Text($0.title).tag($0) }
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("share.background")
            }
            if options.background == .photo {
                PhotosPicker(selection: $photoItem, matching: .images) {
                    Label(photo == nil ? "Choose a photo" : "Change photo", systemImage: "photo")
                        .font(.body.weight(.semibold))
                        .frame(minHeight: 44)
                }
                .foregroundStyle(Theme.accent)
                .accessibilityIdentifier("share.choosePhoto")
            }
            if options.background == .clear || (options.background == .photo && photo != nil) {
                labeled("Text") {
                    Picker("Text", selection: $options.ink) {
                        ForEach(ShareCardInk.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .accessibilityIdentifier("share.ink")
                }
            }
            Toggle(isOn: $animated) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Animate")
                    Text(hasRoute ? "The route draws itself and the numbers count up, as a video"
                                  : "The numbers count up, as a video")
                        .font(.caption).foregroundStyle(Theme.muted)
                }
            }
            .tint(Theme.accent)
            .accessibilityIdentifier("share.animated")
            if hasRoute {
                Toggle(isOn: $options.hidesEnds) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Hide start and finish")
                        Text(unit == .miles ? "Leaves the first and last 0.1 mi off the route"
                                            : "Leaves the first and last 150 m off the route")
                            .font(.caption).foregroundStyle(Theme.muted)
                    }
                }
                .tint(Theme.accent)
                .accessibilityIdentifier("share.hidesEnds")
            }
            if hasHeartRate {
                Toggle("Show heart rate", isOn: $options.showsHeartRate)
                    .tint(Theme.accent)
                    .accessibilityIdentifier("share.showsHeartRate")
            }
        }
        .padding(16)
        .background(Theme.surface)
        .clipShape(RoundedRectangle(cornerRadius: 14))
    }

    private func labeled<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title.uppercased())
                .font(Theme.mono(11, .bold)).tracking(2)
                .foregroundStyle(Theme.muted)
            content()
        }
    }

    private var actions: some View {
        VStack(spacing: 10) {
            if let note = busy ?? status {
                HStack(spacing: 8) {
                    if busy != nil { ProgressView() }
                    Text(note)
                        .font(.footnote)
                        .foregroundStyle(Theme.muted)
                        .multilineTextAlignment(.center)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("share.status")
            }
            if instagram {
                // Instagram is the one orange action; the share sheet is More.
                Button {
                    Task { await shareToInstagram() }
                } label: {
                    Label("Share to Instagram Stories", systemImage: "camera")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(WorkoutPrimaryButtonStyle())
                .accessibilityIdentifier("share.instagram")
                Button {
                    Task { await share() }
                } label: {
                    Label("More…", systemImage: "square.and.arrow.up")
                        .font(.body.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .foregroundStyle(Theme.accent)
                .accessibilityIdentifier("share.send")
            } else {
                Button {
                    Task { await share() }
                } label: {
                    Label("Share", systemImage: "square.and.arrow.up")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(WorkoutPrimaryButtonStyle())
                .accessibilityIdentifier("share.send")
            }
            Button {
                Task { await save() }
            } label: {
                Text(animated ? "Save video" : "Save image")
                    .font(.body.weight(.semibold))
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .foregroundStyle(Theme.accent)
            .accessibilityIdentifier("share.save")
        }
        .disabled(busy != nil)
        .padding(.horizontal, 16)
        .padding(.top, 10)
        .padding(.bottom, 8)
        .background(Theme.background)
    }

    private func render() -> Data? {
        ShareCardRenderer.pngData(source: source, options: options, unit: unit, photo: shownPhoto)
    }

    /// The animated story for the current choices, made once and reused
    /// until a choice changes.
    private func makeVideo() async -> URL? {
        let key = videoKey
        if let video, video.key == key { return video.url }
        busy = "Making the video…"
        defer { busy = nil }
        guard let url = try? await ShareStoryVideo.write(source: source, options: options, unit: unit,
                                                         photo: shownPhoto) else { return nil }
        // Never hand on a video made from choices that have since changed.
        guard videoKey == key else {
            ShareStoryVideo.discard(url)
            return nil
        }
        if let video { ShareStoryVideo.discard(video.url) }
        video = MadeVideo(key: key, url: url)
        return url
    }

    private var videoKey: MadeVideo.Key {
        MadeVideo.Key(options: options, unit: unit, photo: shownPhoto.map { ObjectIdentifier($0) })
    }

    private func share() async {
        status = nil
        let link = ShareCardLinkItem(url: ShareCard.link)
        if animated {
            guard let url = await makeVideo() else {
                status = "The video couldn’t be made. Try again."
                return
            }
            payload = SharePayload(items: [url, link])
        } else {
            guard let data = render(), let image = UIImage(data: data) else {
                status = "The card couldn’t be made. Try again."
                return
            }
            payload = SharePayload(items: [image, link])
        }
    }

    private func shareToInstagram() async {
        status = nil
        let background: InstagramStories.Background?
        var sticker: Data?
        if animated {
            guard let url = await makeVideo(), let data = try? Data(contentsOf: url) else {
                status = "The video couldn’t be made. Try again."
                return
            }
            background = .video(data)
        } else {
            sticker = ShareCardRenderer.stickerPNG(source: source, options: options, unit: unit,
                                                   hasPhoto: shownPhoto != nil)
            guard sticker != nil else {
                status = "The card couldn’t be made. Try again."
                return
            }
            switch options.background {
            case .photo where shownPhoto != nil:
                background = shownPhoto?.jpegData(compressionQuality: 0.9).map { InstagramStories.Background.image($0) }
            case .clear:
                // Instagram picks colors from the sticker; add a photo there.
                background = nil
            case .photo, .navy:
                background = .colors(top: InstagramStories.navyHex, bottom: InstagramStories.navyHex)
            }
        }
        if await InstagramStories.share(background: background, sticker: sticker, link: ShareCard.link) {
            status = "Link copied. In Instagram, add a Link sticker and paste it."
        } else {
            await share()
        }
    }

    private func save() async {
        status = nil
        if animated {
            guard let url = await makeVideo() else {
                status = "The video couldn’t be made. Try again."
                return
            }
            busy = "Saving…"
            status = await ShareCardPhotos.save(video: url)
            busy = nil
        } else {
            guard let data = render() else {
                status = "The card couldn’t be made. Try again."
                return
            }
            busy = "Saving…"
            status = await ShareCardPhotos.save(png: data)
            busy = nil
        }
    }

    private func loadPhoto() async {
        guard let photoItem else { return }
        guard let data = try? await photoItem.loadTransferable(type: Data.self),
              let image = UIImage(data: data) else {
            status = "That photo couldn’t be opened."
            return
        }
        photo = ShareCardRenderer.prepared(image)
        status = nil
    }
}

private struct SharePayload: Identifiable {
    let id = UUID()
    let items: [Any]
}

/// A story video already made, and the choices it was made with.
private struct MadeVideo {
    struct Key: Equatable {
        let options: ShareCardOptions
        let unit: RunDistanceUnit
        let photo: ObjectIdentifier?
    }

    let key: Key
    let url: URL
}

/// Saves a card to Photos: a still as PNG, so a clear sticker keeps its
/// transparency, or the animated story as a video.
enum ShareCardPhotos {
    /// What to tell the member afterwards.
    static func save(png: Data) async -> String {
        await save { $0.addResource(with: .photo, data: png, options: nil) }
    }

    static func save(video url: URL) async -> String {
        await save { $0.addResource(with: .video, fileURL: url, options: nil) }
    }

    private static func save(_ add: @escaping @Sendable (PHAssetCreationRequest) -> Void) async -> String {
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard status == .authorized || status == .limited else {
            return "Tres Fort can’t add to Photos. Allow it in Settings → Tres Fort → Photos."
        }
        do {
            try await PHPhotoLibrary.shared().performChanges {
                add(PHAssetCreationRequest.forAsset())
            }
            return "Saved to Photos."
        } catch {
            return "The card couldn’t be saved. Try again."
        }
    }
}

/// The link that travels with a card. Instagram's share extension takes
/// only the image, so for it the link is copied instead, ready for a Link
/// sticker.
final class ShareCardLinkItem: NSObject, UIActivityItemSource {
    let url: URL

    init(url: URL) { self.url = url }

    func activityViewControllerPlaceholderItem(_ activityViewController: UIActivityViewController) -> Any { url }

    func activityViewController(_ activityViewController: UIActivityViewController,
                                itemForActivityType activityType: UIActivity.ActivityType?) -> Any? {
        guard let activityType else { return url }
        if Self.copiesInstead(activityType) {
            UIPasteboard.general.url = url
            return nil
        }
        if activityType == .saveToCameraRoll { return nil }
        return url
    }

    static func copiesInstead(_ type: UIActivity.ActivityType) -> Bool {
        type.rawValue.lowercased().contains("instagram")
    }
}

struct ShareCardActivityView: UIViewControllerRepresentable {
    let items: [Any]

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

/// The usual sign of a clear background, behind the preview only.
private struct ShareCheckerboard: View {
    var body: some View {
        Canvas { context, size in
            let side: CGFloat = 10
            var row = 0
            var y: CGFloat = 0
            while y < size.height {
                var x: CGFloat = row.isMultiple(of: 2) ? 0 : side
                while x < size.width {
                    context.fill(Path(CGRect(x: x, y: y, width: side, height: side)), with: .color(Theme.surface2))
                    x += 2 * side
                }
                y += side
                row += 1
            }
        }
        .background(Theme.surface)
    }
}
