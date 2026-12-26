import CarPlay
import TalusApp
import TalusCompanionCore
import TalusPackCore
import UIKit

/// Shows recording and saved waypoints on the car screen for one CarPlay connection.
@MainActor
final class CarPlayController {
    private struct OpenDetail {
        let waypointID: String
        let template: CPInformationTemplate
        var content: CarPlayWaypointDetail
    }

    private let model: TalusAppModel
    private let locationSession: CarPlayLocationSession
    private let listTemplate: CPListTemplate
    /// `nil` once the car has disconnected.
    private var interfaceController: CPInterfaceController?
    private var observer: CompanionModelObserver?

    private var shownGroups: [CarPlayListGroup] = []
    private var openDetail: OpenDetail?
    private var alert: CPAlertTemplate?
    /// The tap being handled. Later taps are ignored until it finishes.
    private var selection: CarPlaySelection?
    private var isClosingDetail = false

    init(model: TalusAppModel, interfaceController: CPInterfaceController) {
        self.model = model
        self.interfaceController = interfaceController
        locationSession = CarPlayLocationSession(locationManager: model.locationManager)
        listTemplate = CPListTemplate(title: "Talus", sections: [])
    }

    // MARK: - Connection

    func connect() {
        listTemplate.emptyViewTitleVariants = ["Loading Waypoints"]
        if #available(iOS 18.4, *) {
            listTemplate.showsSpinnerWhileEmpty = true
        }
        // CarPlay requires a root template before the connection callback returns.
        interfaceController?.setRootTemplate(listTemplate, animated: false, completion: nil)

        Task { [weak self, model] in
            // The car can launch Talus without a phone window, so nothing else may have loaded saved data.
            await model.onLaunch()
            self?.showLoadedContent()
        }
    }

    /// Leaves any recording running: the car can disconnect in the middle of a trip.
    func disconnect() {
        guard interfaceController != nil else { return }
        interfaceController = nil
        observer?.stop()
        observer = nil
        selection?.finish()
        selection = nil
        openDetail = nil
        alert = nil
        locationSession.end(
            isNeededElsewhere: model.activeRecordingTrack != nil
                || model.isChangingRecording
                || model.following != nil
                || Self.isPhoneWindowVisible
        )
    }

    private func showLoadedContent() {
        guard interfaceController != nil, observer == nil else { return }
        locationSession.begin()
        let observer = CompanionModelObserver(
            model: model,
            minimumInterval: CarPlayContent.minimumRefreshInterval
        ) { [weak self] snapshot, origin in
            self?.show(snapshot, from: origin)
        }
        self.observer = observer
        observer.start()
    }

    /// The phone map shows the live position, so GPS must stay on while someone can see it.
    private static var isPhoneWindowVisible: Bool {
        UIApplication.shared.connectedScenes.contains { scene in
            scene is UIWindowScene
                && (scene.activationState == .foregroundActive || scene.activationState == .foregroundInactive)
        }
    }

    // MARK: - Content

    /// Updates at once. Only for user actions; other changes arrive through the rate-limited observer.
    ///
    /// Restarting the observer keeps its record of what was last shown correct, so it still reports a change
    /// that returns to an earlier state.
    func refresh() {
        observer?.stop()
        observer?.start()
    }

    private func show(_ snapshot: CompanionSnapshot, from origin: GeoCoordinate?) {
        // Replacing rows during a tap would drop its progress indicator; `finishSelection` catches up.
        guard interfaceController != nil, selection == nil else { return }
        let groups = CarPlayListGroup.groups(
            for: CarPlayContent.sections(
                for: snapshot,
                from: origin,
                maximumItemCount: CPListTemplate.maximumItemCount,
                hasUnreadableWaypoints: model.hasUnreadableWaypoints
            ),
            maximumSectionCount: CPListTemplate.maximumSectionCount
        )
        if groups != shownGroups {
            shownGroups = groups
            listTemplate.updateSections(groups.map(makeSection))
        }
        updateOpenDetail(snapshot, from: origin)
    }

    private func makeSection(_ group: CarPlayListGroup) -> CPListSection {
        let items: [any CPListTemplateItem] = group.rows.map(makeItem)
        return CPListSection(items: items, header: group.header, sectionIndexTitle: nil)
    }

    private func makeItem(_ row: CarPlayRow) -> CPListItem {
        let accessoryType: CPListItemAccessoryType
        if case .showWaypoint = row.action {
            accessoryType = .disclosureIndicator
        } else {
            accessoryType = .none
        }
        let item = CPListItem(
            text: row.title,
            detailText: row.detail,
            image: UIImage(systemName: row.systemImageName),
            accessoryImage: nil,
            accessoryType: accessoryType
        )
        guard let action = row.action else {
            item.isEnabled = false
            return item
        }
        item.handler = { [weak self] _, completion in
            let selection = CarPlaySelection(completion: completion)
            guard let self else {
                selection.finish()
                return
            }
            self.handle(action, selection: selection)
        }
        return item
    }

    // MARK: - Taps

    private func handle(_ action: CarPlayAction, selection newSelection: CarPlaySelection) {
        guard interfaceController != nil, selection == nil, !isClosingDetail else {
            newSelection.finish()
            return
        }
        selection = newSelection
        switch action {
        case .startRecording:
            startRecording()
        case .stopRecording:
            stopRecording()
        case .showWaypoint(let id):
            openWaypoint(id: id)
        }
    }

    /// Ends the current tap and shows whatever changed while it was handled.
    private func finishSelection() {
        selection?.finish()
        selection = nil
        refresh()
    }

    private func startRecording() {
        // The row can lag behind the phone; the refresh then shows the current state instead.
        guard model.activeRecordingTrack == nil, !model.isChangingRecording else {
            finishSelection()
            return
        }
        if let explanation = Self.locationExplanation(for: model.locationManager.authorizationSummary) {
            finishSelection()
            presentAlert(explanation)
            return
        }
        Task { [weak self, model] in
            let didStart = await model.startTrackRecording()
            let failure = didStart ? nil : model.errorMessage
            guard let self else { return }
            self.finishSelection()
            if let failure {
                self.presentAlert([failure, "Recording did not start. When parked, check Talus on iPhone."])
            }
        }
    }

    private func stopRecording() {
        guard let track = model.activeRecordingTrack, !model.isChangingRecording else {
            finishSelection()
            return
        }
        Task { [weak self, model] in
            await model.stopTrackRecording()
            let failure = model.errorMessage
            let wasDiscarded = model.activeRecordingTrack == nil
                && !model.savedTracks.contains { $0.id == track.id }
            guard let self else { return }
            self.finishSelection()
            if let failure {
                self.presentAlert([failure, "Check the recording in Talus on iPhone when parked."])
            } else if wasDiscarded {
                self.presentAlert(["No track saved: no GPS fix arrived while recording.", "No track saved"])
            }
        }
    }

    /// Longest wording first, or `nil` when a recording can start. Access can only be granted on the phone.
    private static func locationExplanation(for authorization: LocationAuthorizationSummary) -> [String]? {
        switch authorization {
        case .authorized:
            return nil
        case .notDetermined:
            return [
                "To record a track, open Talus on iPhone while parked and allow location access.",
                "Allow location access in Talus on iPhone while parked.",
            ]
        case .denied:
            return [
                "Location access is off. To record a track, open Talus on iPhone while parked and turn it on in Settings.",
                "Turn on location access for Talus on iPhone while parked.",
            ]
        case .restricted, .unavailable:
            return [
                "Location is unavailable on this iPhone, so a track cannot be recorded. Open Talus on iPhone while parked for details.",
                "Location is unavailable. Check Talus on iPhone while parked.",
            ]
        }
    }

    // MARK: - Waypoint detail

    private func openWaypoint(id: String) {
        // Driving-task apps may show two levels at most, so a detail only ever opens from the list.
        guard let interfaceController, interfaceController.templates.count < 2,
              let content = CarPlayContent.detail(
                  forWaypointID: id, in: model.companionSnapshot, from: model.companionOrigin
              )
        else {
            finishSelection()
            return
        }
        let template = CPInformationTemplate(
            title: content.title,
            layout: .twoColumn,
            items: Self.informationItems(content),
            actions: []
        )
        openDetail = OpenDetail(waypointID: id, template: template, content: content)
        interfaceController.pushTemplate(template, animated: true) { @Sendable [weak self] didPush, _ in
            Task { @MainActor [weak self] in
                guard let self, self.interfaceController != nil else { return }
                if !didPush { self.openDetail = nil }
                self.finishSelection()
            }
        }
    }

    private func updateOpenDetail(_ snapshot: CompanionSnapshot, from origin: GeoCoordinate?) {
        guard let interfaceController, let detail = openDetail, !isClosingDetail else { return }
        guard interfaceController.templates.contains(where: { $0 === detail.template }) else {
            // The user already went back to the list.
            openDetail = nil
            return
        }
        guard let content = CarPlayContent.detail(
            forWaypointID: detail.waypointID, in: snapshot, from: origin
        ) else {
            closeDeletedDetail()
            return
        }
        guard content != detail.content else { return }
        openDetail?.content = content
        if content.title != detail.content.title { detail.template.title = content.title }
        if content.items != detail.content.items { detail.template.items = Self.informationItems(content) }
    }

    private func closeDeletedDetail() {
        // An alert covers the detail; dismissing it refreshes, which comes back here.
        guard let interfaceController, alert == nil else { return }
        isClosingDetail = true
        interfaceController.popToRootTemplate(animated: true) { @Sendable [weak self] didPop, _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.isClosingDetail = false
                // After a failure the next model change tries again; retrying here could loop.
                if didPop {
                    self.openDetail = nil
                    self.refresh()
                }
            }
        }
    }

    private static func informationItems(_ content: CarPlayWaypointDetail) -> [CPInformationItem] {
        content.items.map { CPInformationItem(title: $0.title, detail: $0.detail) }
    }

    // MARK: - Alerts

    /// - Parameter titleVariants: longest first; CarPlay shows the first one that fits.
    private func presentAlert(_ titleVariants: [String]) {
        guard let interfaceController, alert == nil, interfaceController.presentedTemplate == nil else { return }
        let dismiss = CPAlertAction(title: "OK", style: .cancel) { @Sendable [weak self] _ in
            Task { @MainActor [weak self] in
                self?.dismissAlert()
            }
        }
        let template = CPAlertTemplate(titleVariants: titleVariants, actions: [dismiss])
        alert = template
        interfaceController.presentTemplate(template, animated: true) { @Sendable [weak self] didPresent, _ in
            guard !didPresent else { return }
            Task { @MainActor [weak self] in
                self?.alert = nil
            }
        }
    }

    private func dismissAlert() {
        guard let interfaceController, alert != nil else { return }
        interfaceController.dismissTemplate(animated: true) { @Sendable [weak self] _, _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.alert = nil
                self.refresh()
            }
        }
    }
}

/// Runs a list item's completion exactly once; CarPlay shows progress on the row until then.
@MainActor
private final class CarPlaySelection {
    private var completion: (() -> Void)?

    init(completion: @escaping () -> Void) {
        self.completion = completion
    }

    func finish() {
        let completion = completion
        self.completion = nil
        completion?()
    }
}
