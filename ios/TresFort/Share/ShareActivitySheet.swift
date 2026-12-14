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
/// photo, navy, or clear for a sticker), then share or save it. The image is
/// made on the iPhone; nothing about the activity is uploaded.
struct ShareActivitySheet: View {
    let source: ShareCardSource
    var onClose: () -> Void

    @AppStorage(RunDistanceUnit.preferenceKey) private var unitRaw = RunDistanceUnit.miles.rawValue
    private var unit: RunDistanceUnit { RunDistanceUnit(rawValue: unitRaw) ?? .miles }

    @State private var options = ShareCardOptions()
    @State private var photoItem: PhotosPickerItem?
    @State private var photo: UIImage?
    @State private var payload: SharePayload?
    @State private var status: String?
    @State private var saving = false

    private static let previewScale: CGFloat = 0.55
    private var hasRoute: Bool { source.route.contains { $0.count > 1 } }
    private var hasHeartRate: Bool { (source.averageHeartRate ?? 0) > 0 }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    preview
                    controls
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
        .task(id: photoItem) { await loadPhoto() }
        .sheet(item: $payload) { payload in
            ShareCardActivityView(items: [payload.image, ShareCardLinkItem(url: ShareCard.link)])
                .presentationDetents([.medium, .large])
        }
    }

    private var preview: some View {
        let scale = Self.previewScale
        return ZStack(alignment: .topLeading) {
            if options.background == .clear {
                ShareCheckerboard()
            }
            ShareStickerView(source: source, options: options, unit: unit,
                             photo: options.background == .photo ? photo : nil)
                .scaleEffect(scale, anchor: .topLeading)
        }
        .frame(width: ShareStickerView.size.width * scale, height: ShareStickerView.size.height * scale,
               alignment: .topLeading)
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).stroke(Theme.surface2, lineWidth: 1))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Preview of the share card")
        .accessibilityIdentifier("share.preview")
    }

    private var controls: some View {
        VStack(alignment: .leading, spacing: 14) {
            labeled("Layout") {
                Picker("Layout", selection: $options.layout) {
                    ForEach(ShareCardLayout.allCases) { Text($0.title).tag($0) }
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("share.layout")
            }
            labeled("Background") {
                Picker("Background", selection: $options.background) {
                    ForEach(ShareCardBackground.allCases) { Text($0.title).tag($0) }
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
            if let status {
                Text(status)
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.center)
                    .accessibilityIdentifier("share.status")
            }
            Button {
                share()
            } label: {
                Label("Share", systemImage: "square.and.arrow.up")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(WorkoutPrimaryButtonStyle())
            .accessibilityIdentifier("share.send")
            Button {
                Task { await save() }
            } label: {
                Text(saving ? "Saving…" : "Save image")
                    .font(.body.weight(.semibold))
                    .frame(maxWidth: .infinity, minHeight: 44)
            }
            .foregroundStyle(Theme.accent)
            .disabled(saving)
            .accessibilityIdentifier("share.save")
        }
        .padding(.horizontal, 16)
        .padding(.top, 10)
        .padding(.bottom, 8)
        .background(Theme.background)
    }

    private func render() -> Data? {
        ShareCardRenderer.pngData(source: source, options: options, unit: unit,
                                  photo: options.background == .photo ? photo : nil)
    }

    private func share() {
        guard let data = render(), let image = UIImage(data: data) else {
            status = "The card couldn’t be made. Try again."
            return
        }
        status = nil
        payload = SharePayload(image: image)
    }

    private func save() async {
        guard let data = render() else {
            status = "The card couldn’t be made. Try again."
            return
        }
        saving = true
        defer { saving = false }
        status = await ShareCardPhotos.save(png: data)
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
    let image: UIImage
}

/// Saves a card to Photos as PNG, so a clear sticker keeps its transparency.
enum ShareCardPhotos {
    /// What to tell the member afterwards.
    static func save(png: Data) async -> String {
        let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard status == .authorized || status == .limited else {
            return "Tres Fort can’t add to Photos. Allow it in Settings → Tres Fort → Photos."
        }
        do {
            try await PHPhotoLibrary.shared().performChanges {
                PHAssetCreationRequest.forAsset().addResource(with: .photo, data: png, options: nil)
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
