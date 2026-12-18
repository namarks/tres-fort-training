import UIKit
import UniformTypeIdentifiers

/// Hands a card straight to Instagram's story composer (docs/plans/share-cards
/// P1): a background layer (a photo, a video or two colors) and a sticker
/// the member can move, through Instagram's `instagram-stories://share` URL
/// and pasteboard items. Instagram refuses shares from apps without a Meta
/// app ID, so the button stays hidden until `appID` is set.
enum InstagramStories {
    /// The Meta app ID Instagram checks as `source_application`. It is
    /// public (it rides in the URL), so it lives here rather than in a
    /// secret. Empty until the owner's Meta app exists and is live.
    static let appID = ""

    /// The icon's navy (`BrandPalette.fortNavy`) as Instagram wants a
    /// background color: a hex string.
    static let navyHex = "#15273E"

    /// How long the items wait on the pasteboard for Instagram to read them.
    static let pasteboardLifetime: TimeInterval = 5 * 60

    enum Background: Equatable {
        case image(Data)
        case video(Data)
        /// The same color twice is a plain background, two make a gradient.
        case colors(top: String, bottom: String)
    }

    enum Key {
        static let backgroundImage = "com.instagram.sharedSticker.backgroundImage"
        static let backgroundVideo = "com.instagram.sharedSticker.backgroundVideo"
        static let stickerImage = "com.instagram.sharedSticker.stickerImage"
        static let backgroundTopColor = "com.instagram.sharedSticker.backgroundTopColor"
        static let backgroundBottomColor = "com.instagram.sharedSticker.backgroundBottomColor"
    }

    /// A Meta app ID is a string of digits.
    static func isConfigured(_ id: String) -> Bool {
        !id.isEmpty && id.allSatisfy { $0.isASCII && $0.isNumber }
    }

    static func url(appID: String) -> URL? {
        guard isConfigured(appID) else { return nil }
        var components = URLComponents()
        components.scheme = "instagram-stories"
        components.host = "share"
        components.queryItems = [URLQueryItem(name: "source_application", value: appID)]
        return components.url
    }

    /// The one pasteboard item Instagram reads. The link rides in the same
    /// item as plain text, so pasting into Instagram's Link sticker gives
    /// the Tres Fort link: Instagram doesn't let apps attach a link to a
    /// Story themselves.
    static func pasteboardItem(background: Background?, sticker: Data?, link: URL?) -> [String: Any] {
        var item: [String: Any] = [:]
        switch background {
        case .image(let data): item[Key.backgroundImage] = data
        case .video(let data): item[Key.backgroundVideo] = data
        case .colors(let top, let bottom):
            item[Key.backgroundTopColor] = top
            item[Key.backgroundBottomColor] = bottom
        case nil: break
        }
        if let sticker { item[Key.stickerImage] = sticker }
        if let link {
            item[UTType.url.identifier] = link
            item[UTType.utf8PlainText.identifier] = link.absoluteString
        }
        return item
    }

    /// Whether Share to Instagram Stories can show: the app ID is set and
    /// Instagram is installed (`instagram-stories` is in
    /// `LSApplicationQueriesSchemes`).
    @MainActor static var isAvailable: Bool {
        guard let url = url(appID: appID) else { return false }
        return UIApplication.shared.canOpenURL(url)
    }

    /// Puts the layers on the pasteboard and opens Instagram. False when
    /// Instagram couldn't be opened, so the caller falls back to the share
    /// sheet.
    @MainActor static func share(background: Background?, sticker: Data?, link: URL?) async -> Bool {
        guard let url = url(appID: appID) else { return false }
        UIPasteboard.general.setItems(
            [pasteboardItem(background: background, sticker: sticker, link: link)],
            options: [.expirationDate: Date().addingTimeInterval(pasteboardLifetime)])
        return await UIApplication.shared.open(url)
    }
}
