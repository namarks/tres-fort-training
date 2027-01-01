import Combine
import Foundation

/// One in-memory projection for Today, Buddies and notification actions.
/// Never persist another member's calendar or replay messages in the background.
@MainActor
final class BuddyModel: ObservableObject {
    @Published private(set) var userID: String?
    @Published private(set) var state: BuddyState = .empty
    @Published private(set) var isLoading = false
    @Published private(set) var isSaving = false
    @Published private(set) var isStale = true
    @Published private(set) var refreshFailed = false
    @Published private(set) var isPreviewing = false
    @Published private(set) var previewError: String?
    @Published var error: String?
    @Published var notice: String?
    @Published var notificationFeedback: String?

    private let api: any BuddyAPI
    private let isCurrent: @MainActor () -> Bool
    private var jwt: String?
    private var generation: UInt64 = 0
    private var previewGeneration: UInt64 = 0
    private var read: Task<Bool, Never>?
    private var needsFreshRead = false
    private var pending: (action: BuddyAction, id: String)?

    init(api: any BuddyAPI = APIClient(), isCurrent: @escaping @MainActor () -> Bool = { true }) {
        self.api = api
        self.isCurrent = isCurrent
    }

    var hasCurrentSession: Bool { userID != nil && jwt != nil && isCurrent() }
    var canSend: Bool { hasCurrentSession && !isLoading && !isSaving && !isStale && pending == nil }
    var canRetry: Bool { hasCurrentSession && !isSaving && pending != nil }
    var pendingAction: BuddyAction? { pending?.action }

    func setSession(jwt: String?, userID: String?) {
        guard let jwt, !jwt.isEmpty, let userID, !userID.isEmpty,
              (AuthModel.subject(of: jwt) ?? userID) == userID else {
            self.jwt = nil
            self.userID = nil
            invalidate()
            return
        }
        // Token renewal keeps the same session and any unconfirmed intent.
        // Legacy sessions without a sid are scoped to the exact bearer.
        let previous = self.jwt.map { AuthModel.sessionID(of: $0) ?? $0 }
        if self.userID != userID || previous != (AuthModel.sessionID(of: jwt) ?? jwt) {
            invalidate()
        }
        self.jwt = jwt
        self.userID = userID
    }

    /// Group safety changes can revoke visibility while a request is in flight.
    func invalidate() {
        generation &+= 1
        clearPreview()
        read?.cancel()
        read = nil
        pending = nil
        state = .empty
        isLoading = false
        isSaving = false
        isStale = true
        refreshFailed = false
        error = nil
        notice = nil
        notificationFeedback = nil
    }

    func clearPreview() {
        previewGeneration &+= 1
        isPreviewing = false
        previewError = nil
    }

    /// Only a complete code is eligible. The display name belongs to the
    /// review screen and must not be cached or applied after changing codes.
    func preview(code input: String) async -> String? {
        clearPreview()
        guard hasCurrentSession, let jwt, !Task.isCancelled else { return nil }
        guard let code = BuddyInvite.normalized(input) else {
            previewError = "Enter all 16 characters of the code, or paste the whole link."
            return nil
        }
        let ticket = previewGeneration
        isPreviewing = true
        defer { if previewGeneration == ticket { isPreviewing = false } }
        do {
            let name = try await api.previewBuddy(code: code, jwt: jwt)
            guard previewGeneration == ticket, hasCurrentSession, !Task.isCancelled else { return nil }
            return name
        } catch {
            guard previewGeneration == ticket, hasCurrentSession, !Task.isCancelled else { return nil }
            switch (error as? APIError)?.httpStatus {
            case 400, 404: previewError = "This invite has expired or was already used. Ask your friend for a new one."
            case 429: previewError = "Too many attempts. Try again later."
            default: previewError = "Couldn’t check the invite. Try again."
            }
            return nil
        }
    }

    @discardableResult
    func refresh(afterChange: Bool = false) async -> Bool {
        guard hasCurrentSession, pending == nil else { return false }
        let epoch = generation
        // A push or a newly synced workout can arrive while an older GET
        // is in flight. It cannot vouch for visibility after that change.
        if afterChange { needsFreshRead = true }
        // Foregrounding, a tab appearing and a notification tap can all
        // request the same projection. All callers wait for the same GET.
        if read == nil {
            isLoading = true
            error = nil
            notice = nil
            refreshFailed = false
            read = Task { @MainActor in
                defer {
                    if epoch == generation {
                        read = nil
                        isLoading = false
                    }
                }
                while epoch == generation, hasCurrentSession, let jwt = self.jwt {
                    needsFreshRead = false
                    let value = try? await api.getBuddies(jwt: jwt)
                    guard epoch == generation, hasCurrentSession else { return false }
                    if needsFreshRead || self.jwt != jwt { continue }
                    if let value {
                        state = value
                        isStale = false
                        return true
                    }
                    state = .empty
                    isStale = true
                    refreshFailed = true
                    self.error = "Couldn’t refresh buddies. Try again."
                    return false
                }
                return false
            }
        }
        let ok = await read?.value == true
        return ok && generation == epoch && hasCurrentSession && !isStale
    }

    @discardableResult
    func send(_ action: BuddyAction, id: String? = nil) async -> Bool {
        guard canSend else { return false }
        return await submit(action, id: id ?? UUID().uuidString.lowercased())
    }

    @discardableResult
    func retry() async -> Bool {
        guard canRetry, let pending else { return false }
        return await submit(pending.action, id: pending.id)
    }

    private func submit(_ action: BuddyAction, id: String) async -> Bool {
        guard hasCurrentSession, let jwt else { return false }
        let epoch = generation
        isSaving = true
        pending = (action, id)
        error = nil
        notice = nil
        notificationFeedback = nil
        defer { if generation == epoch { isSaving = false } }

        let rejection: String?
        do {
            try await api.sendBuddyAction(action, id: id, jwt: jwt)
            rejection = nil
        } catch {
            guard epoch == generation, hasCurrentSession else { return false }
            guard let failure = error as? APIError, let status = failure.httpStatus,
                  (400..<500).contains(status), status != 408 else {
                // No definitive response. Keep the exact action and receipt
                // ID, and don't let a background refresh hide the retry.
                state = .empty
                isStale = true
                self.error = "Couldn’t confirm this change. Retry to check it safely."
                return false
            }
            rejection = action.rejection(failure.httpBody)
        }

        guard generation == epoch, hasCurrentSession else { return false }
        // A successful receipt is final even if the next read fails. Only
        // offer a GET in that case, never another POST.
        pending = nil
        let refreshed = await refresh()
        guard generation == epoch, hasCurrentSession else { return false }
        refreshFailed = false
        if let rejection {
            error = refreshed ? rejection : rejection + " Refresh buddies to see the latest."
            return false
        }
        notice = action.confirmation
        return true
    }
}

private extension BuddyAction {
    var confirmation: String {
        switch self {
        case .invite: "Invite link created."
        case .revokeInvite: "Invite link turned off."
        case .request, .connect: "Request sent."
        case .accept, .confirm: "Request accepted."
        case .decline: "Request declined."
        case .cancel: "Request canceled."
        case .end: "Pairing ended."
        case .settings: "Sharing saved."
        case .ask: "You asked for a push."
        case .nudge: "Push sent."
        case .reply: "Reply sent."
        }
    }

    func rejection(_ body: String?) -> String {
        struct Failure: Decodable { let error: String }
        let code = body.flatMap { try? JSONDecoder().decode(Failure.self, from: Data($0.utf8)).error }
        switch code {
        case "stale_day": return "The day changed. Check the current workout."
        case "not_planned": return "There’s no longer a workout planned for today."
        case "buddy_limit": return "You can have up to three buddies, including pending requests."
        case "daily_limit":
            switch self {
            case .request, .connect: return "Wait 24 hours between requests to the same person."
            default: return "You’ve reached today’s limit. Try again tomorrow."
            }
        case "conflict": return "This pairing or message has changed. Review the latest update."
        case "unavailable":
            if case .connect = self { return "This invite has expired or was already used. Ask your friend for a new one." }
            return "That person or request is no longer available."
        default: return "That change wasn’t accepted. Check your buddies before trying again."
        }
    }
}
