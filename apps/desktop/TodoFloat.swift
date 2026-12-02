import AppKit
import WebKit

private let defaultAddress = "https://cloudbase-6gpof2vod07c2f48-1378679147.tcloudbaseapp.com/together/"
private let alternateAddress = "https://together-planner-cloudbase-6gpof2vod07c2f48.webapps.tcloudbase.com/"

private struct Origin: Equatable {
    let scheme: String
    let host: String
    let port: Int

    init?(_ url: URL) {
        guard let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let host = url.host?.lowercased(), !host.isEmpty,
              url.user == nil, url.password == nil else { return nil }
        self.scheme = scheme
        self.host = host
        self.port = url.port ?? (scheme == "https" ? 443 : 80)
    }
}

private func launchURL() -> URL {
    var address = Bundle.main.object(forInfoDictionaryKey: "TodoFloatStartURL") as? String ?? defaultAddress
    let arguments = Array(CommandLine.arguments.dropFirst())
    var index = 0
    while index < arguments.count {
        let argument = arguments[index]
        if argument == "--help" {
            print("用法：TodoFloat [--url https://…]\n启动后仅注册菜单栏；点击网页的待办浮窗按钮后才显示。--url 配置允许的 HTTP(S) 来源。")
            exit(0)
        } else if argument == "--url" {
            index += 1
            guard index < arguments.count else { usageError("--url 后需要提供 HTTP(S) 地址。") }
            address = arguments[index]
        } else if argument.hasPrefix("--url=") {
            address = String(argument.dropFirst("--url=".count))
        } else if !argument.hasPrefix("-psn_") {
            usageError("未知参数：\(argument)")
        }
        index += 1
    }
    guard let url = URL(string: address), let result = widgetURL(url) else {
        usageError("地址需要是没有用户名或密码的有效 HTTP(S) URL。")
    }
    return result
}

private func widgetURL(_ url: URL) -> URL? {
    guard Origin(url) != nil, var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
    var query = (components.queryItems ?? []).filter { $0.name != "view" }
    query.append(URLQueryItem(name: "view", value: "todo-widget"))
    components.queryItems = query
    return components.url
}

private func usageError(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(64)
}

private final class TodoPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

private final class DragBar: NSView {
    override var mouseDownCanMoveWindow: Bool { true }
    override func mouseDown(with event: NSEvent) { window?.performDrag(with: event) }
}

@MainActor
private final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    private let pageURL: URL
    private let origin: Origin
    private let requestScheme: String
    private var panel: TodoPanel!
    private var webView: WKWebView!
    private var statusItem: NSStatusItem!
    private var expandedContent: NSView!
    private var capsule: NSView!
    private var expandedFrame = NSRect(x: 0, y: 0, width: 400, height: 600)
    private var pendingOpenURL: URL?
    private var requestedPageURL: URL?
    private var collapsed = false
    private var changingLayout = false
    private let frameKey = "TodoFloat.expandedFrame"
    private let collapsedFrameKey = "TodoFloat.collapsedFrame"
    private let collapsedKey = "TodoFloat.collapsed"
    private let expandedStyle: NSWindow.StyleMask = [.titled, .closable, .resizable]

    init(url: URL) {
        pageURL = url
        origin = Origin(url)!
        let urlTypes = Bundle.main.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]]
        requestScheme = (urlTypes?.first?["CFBundleURLSchemes"] as? [String])?.first ?? "togethertodo"
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        buildWindow()
        buildStatusMenu()
        buildMainMenu()
        panel.orderOut(nil)
        if let request = pendingOpenURL {
            pendingOpenURL = nil
            openRequestedPage(request)
        }
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        for request in urls {
            guard request.scheme?.lowercased() == requestScheme, request.host?.lowercased() == "open",
                  request.user == nil, request.password == nil, request.port == nil,
                  let components = URLComponents(url: request, resolvingAgainstBaseURL: false),
                  let query = components.queryItems, query.count == 1, query[0].name == "url",
                  let address = query[0].value, let url = URL(string: address),
                  let requestedOrigin = Origin(url), acceptsRequest(from: requestedOrigin) else { continue }
            if panel == nil { pendingOpenURL = pageURL }
            else { openRequestedPage(pageURL) }
        }
    }

    private func acceptsRequest(from requestedOrigin: Origin) -> Bool {
        if requestedOrigin == origin { return true }
        // Both CloudBase URLs serve the same app. Load the canonical page so
        // the floating window has one sign-in session across both entry points.
        return origin == URL(string: defaultAddress).flatMap(Origin.init) &&
            requestedOrigin == URL(string: alternateAddress).flatMap(Origin.init)
    }

    private func openRequestedPage(_ url: URL) {
        if requestedPageURL != url {
            requestedPageURL = url
            webView.load(URLRequest(url: url))
        }
        showWindow(nil)
    }

    private func buildWindow() {
        changingLayout = true
        panel = TodoPanel(contentRect: NSRect(x: 0, y: 0, width: 400, height: 572),
                          styleMask: expandedStyle, backing: .buffered, defer: false)
        panel.title = "待办"
        panel.delegate = self
        panel.isReleasedWhenClosed = false
        panel.level = .floating
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.isMovableByWindowBackground = true
        panel.minSize = NSSize(width: 320, height: 460)
        panel.setFrame(NSRect(x: 0, y: 0, width: 400, height: 600), display: false)
        panel.center()
        if let stored = UserDefaults.standard.string(forKey: frameKey) {
            let frame = NSRectFromString(stored)
            if frame.width >= 320 && frame.height >= 460 && isOnScreen(frame) {
                panel.setFrame(frame, display: false)
            }
        }
        expandedFrame = panel.frame

        let root = NSView()
        root.wantsLayer = true
        root.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
        panel.contentView = root
        expandedContent = NSView()
        capsule = DragBar()
        for view in [expandedContent!, capsule!] {
            view.translatesAutoresizingMaskIntoConstraints = false
            root.addSubview(view)
            NSLayoutConstraint.activate([
                view.leadingAnchor.constraint(equalTo: root.leadingAnchor),
                view.trailingAnchor.constraint(equalTo: root.trailingAnchor),
                view.topAnchor.constraint(equalTo: root.topAnchor),
                view.bottomAnchor.constraint(equalTo: root.bottomAnchor)
            ])
        }

        let bar = DragBar()
        bar.translatesAutoresizingMaskIntoConstraints = false
        expandedContent.addSubview(bar)
        let label = NSTextField(labelWithString: "待办")
        label.font = .systemFont(ofSize: 12, weight: .medium)
        let collapseButton = NSButton(title: "收起", target: self, action: #selector(collapseWindow(_:)))
        collapseButton.bezelStyle = .rounded
        collapseButton.toolTip = "隐藏待办内容，收起为小胶囊"
        let controls = NSStackView(views: [label, NSView(), collapseButton])
        controls.orientation = .horizontal
        controls.spacing = 8
        controls.translatesAutoresizingMaskIntoConstraints = false
        bar.addSubview(controls)

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.translatesAutoresizingMaskIntoConstraints = false
        expandedContent.addSubview(webView)
        NSLayoutConstraint.activate([
            bar.topAnchor.constraint(equalTo: expandedContent.topAnchor),
            bar.leadingAnchor.constraint(equalTo: expandedContent.leadingAnchor),
            bar.trailingAnchor.constraint(equalTo: expandedContent.trailingAnchor),
            bar.heightAnchor.constraint(equalToConstant: 36),
            controls.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 10),
            controls.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -8),
            controls.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            webView.leadingAnchor.constraint(equalTo: expandedContent.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: expandedContent.trailingAnchor),
            webView.topAnchor.constraint(equalTo: bar.bottomAnchor),
            webView.bottomAnchor.constraint(equalTo: expandedContent.bottomAnchor)
        ])

        let capsuleLabel = NSTextField(labelWithString: "待办")
        capsuleLabel.font = .systemFont(ofSize: 12, weight: .medium)
        let expandButton = NSButton(title: "展开", target: self, action: #selector(expandWindow(_:)))
        expandButton.bezelStyle = .rounded
        let capsuleControls = NSStackView(views: [capsuleLabel, expandButton])
        capsuleControls.orientation = .horizontal
        capsuleControls.spacing = 10
        capsuleControls.translatesAutoresizingMaskIntoConstraints = false
        capsule.addSubview(capsuleControls)
        NSLayoutConstraint.activate([
            capsuleControls.centerXAnchor.constraint(equalTo: capsule.centerXAnchor),
            capsuleControls.centerYAnchor.constraint(equalTo: capsule.centerYAnchor)
        ])
        capsule.isHidden = true
        changingLayout = false
        if UserDefaults.standard.bool(forKey: collapsedKey) { collapseWindow(nil) }
    }

    private func buildStatusMenu() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.button?.image = NSImage(systemSymbolName: "checklist", accessibilityDescription: "待办浮窗")
        statusItem.button?.toolTip = "待办浮窗"
        let menu = NSMenu()
        for (title, action) in [("显示待办浮窗", #selector(showWindow(_:))),
                                ("隐藏待办浮窗", #selector(hideWindow(_:))),
                                ("收起为小胶囊", #selector(collapseWindow(_:))),
                                ("展开待办浮窗", #selector(expandWindow(_:)))] {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
            item.target = self
            menu.addItem(item)
        }
        menu.addItem(.separator())
        let quit = NSMenuItem(title: "退出待办浮窗", action: #selector(quitApp(_:)), keyEquivalent: "q")
        quit.target = self
        menu.addItem(quit)
        statusItem.menu = menu
    }

    private func buildMainMenu() {
        let menu = NSMenu()
        let applicationItem = NSMenuItem()
        let applicationMenu = NSMenu(title: "待办浮窗")
        let quit = NSMenuItem(title: "退出待办浮窗", action: #selector(quitApp(_:)), keyEquivalent: "q")
        quit.target = self
        applicationMenu.addItem(quit)
        applicationItem.submenu = applicationMenu
        menu.addItem(applicationItem)
        NSApp.mainMenu = menu
    }

    private func isOnScreen(_ frame: NSRect) -> Bool {
        NSScreen.screens.contains { $0.visibleFrame.intersection(frame).width >= 80 && $0.visibleFrame.intersection(frame).height >= 30 }
    }

    @objc private func showWindow(_ sender: Any?) {
        if requestedPageURL == nil {
            requestedPageURL = pageURL
            webView.load(URLRequest(url: pageURL))
        }
        if !isOnScreen(panel.frame) { panel.center() }
        panel.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc private func hideWindow(_ sender: Any?) { panel.orderOut(nil) }

    @objc private func collapseWindow(_ sender: Any?) {
        guard !collapsed else { return }
        changingLayout = true
        expandedFrame = panel.frame
        UserDefaults.standard.set(NSStringFromRect(expandedFrame), forKey: frameKey)
        // Hide the actual web content before changing the window's geometry.
        webView.isHidden = true
        expandedContent.isHidden = true
        capsule.isHidden = false
        collapsed = true
        panel.styleMask = [.borderless]
        panel.minSize = NSSize(width: 130, height: 40)
        panel.contentView?.layer?.cornerRadius = 12
        panel.contentView?.layer?.masksToBounds = true
        var frame = NSRect(x: expandedFrame.minX, y: expandedFrame.maxY - 40, width: 130, height: 40)
        if let stored = UserDefaults.standard.string(forKey: collapsedFrameKey) {
            let saved = NSRectFromString(stored)
            if isOnScreen(saved) { frame.origin = saved.origin }
        }
        panel.setFrame(frame, display: true)
        UserDefaults.standard.set(true, forKey: collapsedKey)
        changingLayout = false
    }

    @objc private func expandWindow(_ sender: Any?) {
        guard collapsed else { showWindow(sender); return }
        changingLayout = true
        UserDefaults.standard.set(NSStringFromRect(panel.frame), forKey: collapsedFrameKey)
        collapsed = false
        panel.styleMask = expandedStyle
        panel.minSize = NSSize(width: 320, height: 460)
        panel.contentView?.layer?.cornerRadius = 0
        panel.setFrame(expandedFrame, display: true)
        capsule.isHidden = true
        expandedContent.isHidden = false
        webView.isHidden = false
        UserDefaults.standard.set(false, forKey: collapsedKey)
        changingLayout = false
        showWindow(sender)
    }

    @objc private func quitApp(_ sender: Any?) { NSApp.terminate(nil) }

    func windowShouldClose(_ sender: NSWindow) -> Bool { hideWindow(nil); return false }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { false }
    func windowDidMove(_ notification: Notification) { saveFrame() }
    func windowDidResize(_ notification: Notification) { saveFrame() }
    private func saveFrame() {
        guard !changingLayout else { return }
        if collapsed { UserDefaults.standard.set(NSStringFromRect(panel.frame), forKey: collapsedFrameKey) }
        else {
            expandedFrame = panel.frame
            UserDefaults.standard.set(NSStringFromRect(expandedFrame), forKey: frameKey)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url, let requestedOrigin = Origin(url) else {
            decisionHandler(.cancel)
            return
        }
        guard requestedOrigin == origin else {
            decisionHandler(.cancel)
            if navigationAction.navigationType == .linkActivated { NSWorkspace.shared.open(url) }
            return
        }
        if navigationAction.targetFrame == nil {
            decisionHandler(.cancel)
            NSWorkspace.shared.open(url)
        } else { decisionHandler(.allow) }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = navigationAction.request.url, let requestedOrigin = Origin(url) else { return nil }
        if requestedOrigin == origin || navigationAction.navigationType == .linkActivated { NSWorkspace.shared.open(url) }
        return nil
    }
}

@main
private struct TodoFloatMain {
    @MainActor
    static func main() {
        let url = launchURL()
        let app = NSApplication.shared
        let delegate = AppDelegate(url: url)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
