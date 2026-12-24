import SwiftUI

enum RailPanel { case list, chat }

/// Where the Modern shell is: the rail's selection, the open room, and how far that room's card is slid in.
/// The card lies over the rail and the list, so opening, closing and dragging it move one layer and lay out nothing.
@MainActor
@Observable
final class RailNavigator {
    var selection: SidebarSelection = .home
    /// The room on the card; nil once the card has slid away
    private(set) var room: Route?
    /// What is pushed over that room
    var path: [Route] = []
    private(set) var panel: RailPanel = .list
    /// `panel` once the slide has ended, for what shouldn't change halfway
    private(set) var settledPanel: RailPanel = .list
    private(set) var drag: CGFloat = 0
    /// Told when a slide starts and ends
    @ObservationIgnored var onSliding: ((Bool) -> Void)?
    @ObservationIgnored private var pendingOpen: Task<Void, Never>?
    /// Counts slides and drags, so a slide that was overtaken doesn't finish
    @ObservationIgnored private var movement = 0

    var topRoute: Route? { path.last ?? room }

    func open(_ route: Route) {
        path = []
        guard route != room else { return slide(to: .chat) }
        room = route
        guard panel == .list else { return slide(to: .chat) }
        movement += 1
        // Building the room blocks the main thread, so it slides in once its messages are there
        pendingOpen?.cancel()
        pendingOpen = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            if !Task.isCancelled { self?.slide(to: .chat) }
        }
    }

    func roomReady() {
        if pendingOpen != nil { slide(to: .chat) }
    }

    func showList() {
        guard room != nil else { return }
        slide(to: .list)
    }

    func dragged(to translation: CGFloat) {
        movement += 1
        drag = translation
    }

    func endDrag(velocity: CGFloat, width: CGFloat) {
        let current = offset(width: width)
        let target = Self.target(offset: current, velocity: velocity, width: width)
        let distance = (target == .list ? width : 0) - current
        slide(to: target, velocity: Self.springVelocity(velocity, distance: distance))
    }

    /// The card's distance from its open position
    func offset(width: CGFloat) -> CGFloat {
        guard room != nil else { return width }
        return min(max((panel == .list ? width : 0) + drag, 0), width)
    }

    /// Where a released card goes: a flick counts as well as the distance
    nonisolated static func target(offset: CGFloat, velocity: CGFloat, width: CGFloat) -> RailPanel {
        offset + velocity * 0.15 > width / 2 ? .list : .chat
    }

    /// The finger's speed as a spring takes it, relative to the distance left
    nonisolated static func springVelocity(_ velocity: CGFloat, distance: CGFloat) -> CGFloat {
        abs(distance) < 1 ? 0 : min(max(velocity / distance, 0), 12)
    }

    private func slide(to next: RailPanel, velocity: CGFloat = 0) {
        pendingOpen?.cancel()
        pendingOpen = nil
        movement += 1
        let current = movement
        onSliding?(true)
        withAnimation(.interpolatingSpring(duration: WZ.MotionDuration.slow, bounce: 0, initialVelocity: velocity),
                      completionCriteria: .removed) {
            drag = 0
            panel = next
        } completion: { [self] in
            guard movement == current else { return }
            settledPanel = next
            if next == .list {
                room = nil
                path = []
            }
            onSliding?(false)
        }
    }
}

/// How a room on the Modern shell's card goes back to the list, where there is no stack to pop
struct RailRoomActions {
    let showList: () -> Void
    /// The room has its messages and can slide in
    let ready: () -> Void
}

extension EnvironmentValues {
    @Entry var railRoom: RailRoomActions?
    /// Opens a voice room: its sheet to join from, or its call when you're in it
    @Entry var voiceOpener: ((String) -> Void)?
}

/// Moves the room's card. It is the only view that reads the offset, so a drag re-evaluates nothing else.
struct RailCard: ViewModifier {
    let nav: RailNavigator
    let width: CGFloat
    @Environment(\.theme) private var theme

    func body(content: Content) -> some View {
        let offset = nav.offset(width: width)
        let shape = RoundedRectangle(cornerRadius: offset == 0 ? 0 : WZ.Radius.xl, style: .continuous)
        content
            .mask { shape.ignoresSafeArea() }
            .background {
                shape.fill(theme.bgSecondary)
                    .shadow(color: .black.opacity(offset == 0 ? 0 : 0.25), radius: WZ.Space.space6)
                    .ignoresSafeArea()
            }
            .offset(x: offset)
            .allowsHitTesting(nav.panel == .chat)
    }
}

/// Drags the card to the right from anywhere in the room; swiping left stays with replies
struct RailPanGesture: UIGestureRecognizerRepresentable {
    let canBegin: () -> Bool
    let onBegin: () -> Void
    let onChange: (CGFloat) -> Void
    let onEnd: (CGFloat) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.delegate = context.coordinator
        context.coordinator.canBegin = canBegin
        return pan
    }

    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) {
        context.coordinator.canBegin = canBegin
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        switch recognizer.state {
        case .began: onBegin()
        case .changed: onChange(recognizer.translation(in: recognizer.view).x)
        case .ended: onEnd(recognizer.velocity(in: recognizer.view).x)
        case .cancelled, .failed: onEnd(0)
        default: break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var canBegin: () -> Bool = { false }

        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: pan.view)
            return velocity.x > 0 && velocity.x > abs(velocity.y) * 1.6 && canBegin()
        }
    }
}
