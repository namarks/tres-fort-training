import SwiftUI
import UIKit

/// Tapping a number replaces it. SwiftUI's TextField puts the caret where
/// the tap landed, so typing 100 over 95 made 10095 (app-design-pass P35).
private struct SelectsNumberOnFocus: ViewModifier {
    func body(content: Content) -> some View {
        content.onReceive(NotificationCenter.default.publisher(for: UITextField.textDidBeginEditingNotification)) { note in
            guard let field = note.object as? UITextField, Self.isNumeric(field.keyboardType) else { return }
            // After UIKit has placed its own caret for the tap.
            DispatchQueue.main.async {
                guard field.isFirstResponder else { return }
                field.selectedTextRange = field.textRange(from: field.beginningOfDocument, to: field.endOfDocument)
            }
        }
    }

    private static func isNumeric(_ keyboard: UIKeyboardType) -> Bool {
        [.numberPad, .decimalPad, .numbersAndPunctuation].contains(keyboard)
    }
}

extension View {
    /// Selects the whole value when a number field in this form is tapped.
    /// Text fields such as names and notes keep the caret where it was put.
    func selectsNumberOnFocus() -> some View { modifier(SelectsNumberOnFocus()) }

    /// Asks about a value that looks mistyped; the member can save it anyway.
    func setEntryQuestion(_ question: Binding<SetEntryCheck.Question?>, onSave: @escaping () -> Void) -> some View {
        alert(question.wrappedValue?.title ?? "", isPresented: Binding(
            get: { question.wrappedValue != nil }, set: { if !$0 { question.wrappedValue = nil } }
        ), presenting: question.wrappedValue) { _ in
            Button("Save anyway", action: onSave)
            Button("Go back", role: .cancel) {}
        } message: { Text($0.message) }
    }
}

/// Asks before saving a set value that looks mistyped. It never refuses one:
/// the member knows what they lifted.
enum SetEntryCheck {
    struct Question: Equatable {
        let title: String
        let message: String
    }

    /// Beyond these a number is questioned even with nothing to compare.
    static let mostPounds = 1500.0
    static let mostReps = 100
    static let mostSeconds = 2 * 60 * 60

    /// `previous` holds the values the editor opened with; its weight is nil
    /// when no load was known. Weights are in `storedUnit`, and the question
    /// names them in `unit`, as the editor shows them. Values that didn't
    /// change are never questioned.
    static func question(weight: Double, previousWeight: Double?, storedUnit: WeightUnit, unit: WeightUnit,
                         count: Int, previousCount: Int, timed: Bool) -> Question? {
        if let question = weightQuestion(weight, previous: previousWeight, storedUnit: storedUnit, unit: unit) {
            return question
        }
        let most = timed ? mostSeconds : mostReps
        if count != previousCount,
           count > most || jumps(from: Double(previousCount), to: Double(count), byAtLeast: timed ? 300 : 20) {
            let label = { (value: Int) in timed ? "\(value) seconds" : "\(value) rep\(value == 1 ? "" : "s")" }
            return Question(title: "Save \(label(count))?",
                            message: message(previous: previousCount == 0 ? nil : label(previousCount)))
        }
        return nil
    }

    /// The same for a load entered on its own, as in the set runner.
    static func weightQuestion(_ weight: Double, previous: Double?,
                               storedUnit: WeightUnit, unit: WeightUnit) -> Question? {
        let pounds = abs(storedUnit.convert(weight, to: .lb))
        let previousPounds = previous.map { abs(storedUnit.convert($0, to: .lb)) }
        guard weight != previous,
              pounds > mostPounds || jumps(from: previousPounds ?? 0, to: pounds, byAtLeast: 100) else { return nil }
        let label = { (value: Double) in "\(WeightUnit.text(storedUnit.convert(value, to: unit))) \(unit.rawValue)" }
        return Question(title: "Save \(label(weight))?",
                        message: message(previous: previous.flatMap { $0 == 0 ? nil : label($0) }))
    }

    /// More than five times as much is what an extra digit does; a real
    /// change of weight or reps between sets is far smaller.
    private static func jumps(from old: Double, to new: Double, byAtLeast least: Double) -> Bool {
        old > 0 && new > old * 5 && new - old >= least
    }

    private static func message(previous: String?) -> String {
        guard let previous else { return "That's unusually high. Check for an extra digit." }
        return "It was \(previous). Check for an extra digit."
    }
}
