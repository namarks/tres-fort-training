import SwiftUI

enum AppInformation {
    static let blockPlannerURL = URL(string: "https://app.tresfort.app/#block")!
    static let privacyURL = URL(string: "https://tresfort.app/privacy")!
    static let supportURL = URL(string: "mailto:nick@tresfort.app")!
    /// The App Store page's write-a-review screen. A tap may open it
    /// directly, unlike StoreKit's rating prompt (see ReviewPrompt.swift).
    static let writeReviewURL = URL(string: "https://apps.apple.com/app/id6772375823?action=write-review")!
    static let openAIPrivacyURL = URL(string: "https://openai.com/policies/privacy-policy/")!
    static let codexMCPGuideURL = URL(string: "https://learn.chatgpt.com/docs/extend/mcp")!
    static let codexRemoteGuideURL = URL(string: "https://learn.chatgpt.com/docs/remote-connections")!
    static let anthropicPrivacyURL = URL(string: "https://www.anthropic.com/legal/privacy")!
    static let chatGPTPluginsURL = URL(string: "https://chatgpt.com/plugins")!
}

struct PrivacyPolicyLink: View {
    var body: some View {
        Link(destination: AppInformation.privacyURL) {
            Text("Privacy policy").frame(minHeight: 44)
        }
        .accessibilityIdentifier("app.privacy-policy")
    }
}
