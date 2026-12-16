import AppKit
import SwiftUI

@main
private final class StatusBar: NSObject, NSApplicationDelegate {
    private let base = URL(string: "http://127.0.0.1:\(ProcessInfo.processInfo.environment["AGENT_USAGE_PORT"] ?? "43127")")!
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let popover = NSPopover()
    private let panelState = UsagePanelState()
    private let primaryFont = NSFont.systemFont(ofSize: 11, weight: .medium)
    private let secondaryFont = NSFont.systemFont(ofSize: 9)
    private let icons = ProviderIcons()
    private var snapshot: Snapshot?
    private var unavailable = false
    private var fetching = false
    private var starting = false
    private var startError: String?
    private var lastStatusKey: String?

    static func main() {
        let application = NSApplication.shared
        let statusBar = StatusBar()
        application.setActivationPolicy(.accessory)
        application.delegate = statusBar
        withExtendedLifetime(statusBar) { application.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        item.button?.target = self
        item.button?.action = #selector(togglePanel)
        item.button?.setAccessibilityLabel("Agent Usage")
        item.button?.setAccessibilityIdentifier("agent-usage-status")
        popover.behavior = .transient
        popover.contentViewController = NSHostingController(rootView: UsagePanel(
            state: panelState, icons: icons,
            openDashboard: { [weak self] in self?.openDashboard() },
            openSettings: { [weak self] in self?.openDashboard(section: "") },
            refresh: { [weak self] in self?.refresh() },
            quit: { NSApp.terminate(nil) },
            startServer: { [weak self] in self?.startServer() },
            selectionChanged: { [weak self] in self?.resizePanel() }
        ))
        render()
        refresh()
        let poll = Timer(timeInterval: 30, target: self, selector: #selector(refresh), userInfo: nil, repeats: true)
        RunLoop.main.add(poll, forMode: .common)
    }

    @objc private func togglePanel() {
        if popover.isShown {
            popover.performClose(nil)
            return
        }
        guard let button = item.button else { return }
        panelState.provider = nil
        resizePanel()
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
    }

    private func resizePanel() {
        let availableHeight = item.button?.window?.screen?.visibleFrame.height ?? 720
        let preferredHeight = UsagePanel.preferredHeight(for: panelState.content, provider: panelState.provider)
        popover.contentSize = NSSize(width: UsagePanel.width, height: min(preferredHeight, availableHeight - 28))
    }

    @objc private func refresh() {
        guard !fetching else { return }
        fetching = true
        panelState.content.fetching = true
        let request = URLRequest(url: base.appendingPathComponent("api/quota"),
                                 cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 45)
        URLSession.shared.dataTask(with: request) { [weak self] data, response, _ in
            let result: Snapshot?
            if (response as? HTTPURLResponse)?.statusCode == 200, let data {
                result = try? JSONDecoder().decode(Snapshot.self, from: data)
            } else {
                result = nil
            }
            DispatchQueue.main.async {
                guard let self else { return }
                self.fetching = false
                // A slow or failed refresh (CLI probe timeouts) keeps the last snapshot instead of blanking the title to "—".
                if let result { self.snapshot = result }
                self.unavailable = self.snapshot == nil
                if result != nil { self.startError = nil }
                self.render()
            }
        }.resume()
    }

    private func render() {
        let now = Date()
        panelState.content = UsagePanelState.Content(
            snapshot: snapshot,
            message: unavailable ? startError ?? "Agent Usage server unavailable" : "Loading Agent Usage…",
            unavailable: unavailable, starting: starting, fetching: fetching, now: now
        )
        renderStatus(now: now)
        if popover.isShown { resizePanel() }
    }

    private func renderStatus(now: Date) {
        guard let button = item.button else { return }

        let rows = snapshot?.quota ?? []
        let active = snapshot?.activeProviders ?? []
        let calendar = Calendar.autoupdatingCurrent
        let settings = snapshot?.settings
        let clock = QuotaClock(
            now: now,
            calendar: calendar,
            use12HourClock: settings?.use12HourClock ?? false,
            showTimeRemaining: settings?.showTimeRemaining ?? false
        )
        let details = rows.map { row in
            let windows = row.windows.map { window in
                let amount = window.knownRemaining.map { "\(Int($0))% left" } ?? "Unavailable"
                let reset = window.reset.map { clock.label($0, full: true) } ?? "Reset time unavailable"
                return "\(window.displayName) \(amount) · \(reset)"
            }
            return ([row.label] + windows).joined(separator: "\n")
        }.joined(separator: "\n\n")
        button.toolTip = details.isEmpty ? "Agent Usage" : details

        let titles = StatusTitle.select(rows: rows.map(\.titleSource), active: active, now: now, calendar: calendar,
                                        thresholds: settings?.titleThresholds ?? .init(),
                                        titleProviders: settings?.titleProviders ?? [:],
                                        monitored: settings?.providers,
                                        use12HourClock: settings?.use12HourClock ?? false,
                                        showTimeRemaining: settings?.showTimeRemaining ?? false)
        guard !titles.isEmpty else {
            item.length = NSStatusItem.variableLength
            button.image = nil
            button.title = "—"
            button.setAccessibilityValue("Quota unavailable")
            lastStatusKey = nil
            return
        }

        let spacing: CGFloat = 8
        let inset: CGFloat = 10
        let layout = StatusTitle.fit(titles, maxWidth: 360 - inset, spacing: spacing) { title, compact in
            Double(StatusTitleImage.measureColumn(
                title, compact: compact, icons: self.icons,
                primaryFont: self.primaryFont, secondaryFont: self.secondaryFont
            ))
        }
        let statusKey = (try? JSONEncoder().encode(layout)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
        if statusKey != lastStatusKey || statusKey.isEmpty || button.image == nil {
            let image = StatusTitleImage.render(
                titles: layout.titles, compact: layout.compact, icons: icons,
                primaryFont: primaryFont, secondaryFont: secondaryFont, spacing: spacing
            )
            button.title = ""
            button.image = image
            button.imagePosition = .imageOnly
            item.length = ceil(image.size.width) + inset
            lastStatusKey = statusKey
        }
        button.setAccessibilityValue(details.isEmpty ? titles.map {
            UsageProvider(rawValue: $0.provider)?.name ?? $0.provider
        }.joined(separator: ", ") : details)
    }

    private func openDashboard(section: String? = nil) {
        popover.performClose(nil)
        NSWorkspace.shared.open(DashboardLink.url(base: base, settingsSection: section))
    }

    private func startServer() {
        guard !starting else { return }
        let launch = Process()
        let home = ProcessInfo.processInfo.environment["HOME"].map { URL(fileURLWithPath: $0, isDirectory: true) }
            ?? FileManager.default.homeDirectoryForCurrentUser
        launch.executableURL = home.appendingPathComponent(".local/bin/agent-usage")
        launch.arguments = ["ensure-running"]
        if CommandLine.arguments.contains("--allow-worktree") {
            launch.arguments?.append("--allow-worktree")
        }
        launch.terminationHandler = { [weak self] process in
            let success = process.terminationStatus == 0
            DispatchQueue.main.async { self?.serverStarted(success) }
        }
        starting = true
        startError = nil
        render()
        do { try launch.run() } catch { serverStarted(false) }
    }

    private func serverStarted(_ success: Bool) {
        starting = false
        startError = success ? nil : "Could not start Agent Usage. Check the local launcher."
        render()
        if success { refresh() }
    }
}
