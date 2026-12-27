// Nexus for Mac: one window on the bundled Node server, which runs as a child of this app.
import Cocoa
import WebKit

/// Apps opened from Finder get a tiny PATH and no exported keys, so ask the login shell once.
func loginEnvironment() -> [String: String] {
    var env = ProcessInfo.processInfo.environment
    let begin = "__NEXUS_ENV_BEGIN__", end = "__NEXUS_ENV_END__"
    let shell = Process()
    shell.executableURL = URL(fileURLWithPath: env["SHELL"] ?? "/bin/zsh")
    shell.arguments = ["-ilc", "printf \(begin); /usr/bin/env -0; printf \(end)"]
    let out = Pipe()
    shell.standardInput = FileHandle.nullDevice
    shell.standardOutput = out
    shell.standardError = FileHandle.nullDevice

    final class Buffer { var data = Data() } // shared with the reading thread, under the lock
    let done = DispatchSemaphore(value: 0)
    let lock = NSLock()
    let buffer = Buffer()
    out.fileHandleForReading.readabilityHandler = { handle in
        let chunk = handle.availableData
        lock.lock()
        buffer.data.append(chunk)
        let complete = chunk.isEmpty || buffer.data.range(of: Data(end.utf8)) != nil
        lock.unlock()
        if complete {
            handle.readabilityHandler = nil
            done.signal()
        }
    }
    if (try? shell.run()) != nil {
        _ = done.wait(timeout: .now() + 5)
        // An interactive shell ignores SIGTERM.
        if shell.isRunning { kill(shell.processIdentifier, SIGKILL) }
    }
    out.fileHandleForReading.readabilityHandler = nil

    lock.lock()
    defer { lock.unlock() }
    let data = buffer.data
    if let first = data.range(of: Data(begin.utf8)),
       let last = data.range(of: Data(end.utf8), in: first.upperBound..<data.endIndex) {
        for entry in data.subdata(in: first.upperBound..<last.lowerBound).split(separator: 0) {
            let pair = String(decoding: entry, as: UTF8.self).split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            if pair.count == 2 { env[String(pair[0])] = String(pair[1]) }
        }
    }
    let home = NSHomeDirectory()
    var path = (env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin").split(separator: ":").map(String.init)
    for dir in ["\(home)/.local/bin", "\(home)/.claude/local", "/opt/homebrew/bin", "/usr/local/bin"] where !path.contains(dir) {
        path.append(dir)
    }
    env["PATH"] = path.joined(separator: ":")
    env["NODE_OPTIONS"] = nil // options meant for another Node can stop the bundled one
    env["NEXUS_PARENT"] = "stdin"
    return env
}

// The page runs to the top edge; this strip over it keeps the window draggable.
final class DragStrip: NSView {
    override func mouseDown(with event: NSEvent) {
        if event.clickCount == 2 { window?.performZoom(nil) } else { window?.performDrag(with: event) }
    }
}

let pageColor = NSColor(srgbRed: 8 / 255, green: 9 / 255, blue: 10 / 255, alpha: 1)

@MainActor func ask(_ title: String, _ text: String, _ buttons: [String]) -> Int {
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = text
    for button in buttons { alert.addButton(withTitle: button) }
    return alert.runModal().rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
}

@MainActor func chooseFolder() -> String? {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.canCreateDirectories = true
    panel.prompt = "Open"
    return panel.runModal() == .OK ? panel.url?.path : nil
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    var environment: [String: String]?
    var server: Process?
    var arguments: [String] = []
    var folder: String?
    var port: Int?
    var output = ""
    var errors = ""

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMenu()
        let configuration = WKWebViewConfiguration()
        // The page leaves room for the traffic lights only here.
        configuration.userContentController.addUserScript(WKUserScript(
            source: "document.documentElement.classList.add('mac')", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.title = "Nexus"
        window.contentMinSize = NSSize(width: 380, height: 500)
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.backgroundColor = pageColor
        let content = NSView(frame: NSRect(x: 0, y: 0, width: 1280, height: 820))
        webView.frame = content.bounds
        webView.autoresizingMask = [.width, .height]
        content.addSubview(webView)
        let strip = DragStrip(frame: NSRect(x: 0, y: 820 - 28, width: 1280, height: 28))
        strip.autoresizingMask = [.width, .minYMargin]
        content.addSubview(strip)
        window.contentView = content
        window.makeFirstResponder(webView)
        window.center()
        window.setFrameAutosaveName("main")
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        blank()
        DispatchQueue.global(qos: .userInitiated).async {
            let env = loginEnvironment()
            DispatchQueue.main.async {
                self.environment = env
                self.openSavedFolder()
            }
        }
    }

    func blank() {
        webView.loadHTMLString("<body style=\"background:#08090a\"></body>", baseURL: nil)
    }

    func openSavedFolder() {
        var isDirectory: ObjCBool = false
        if let saved = UserDefaults.standard.string(forKey: "folder"),
           FileManager.default.fileExists(atPath: saved, isDirectory: &isDirectory), isDirectory.boolValue {
            return start([saved])
        }
        while true {
            switch ask("Where are your notes?", "Nexus shows a folder of markdown files.",
                       ["New Nexus folder", "Choose a folder", "Try the demo", "Quit"]) {
            case 0:
                let new = NSHomeDirectory() + "/Nexus"
                do {
                    try FileManager.default.createDirectory(atPath: new, withIntermediateDirectories: true)
                    return use(new)
                } catch {
                    _ = ask("Could not create the folder", error.localizedDescription, ["OK"])
                }
            case 1:
                if let chosen = chooseFolder() { return use(chosen) }
            case 2:
                return start(["--demo"])
            default:
                return NSApp.terminate(nil)
            }
        }
    }

    func use(_ chosen: String) {
        UserDefaults.standard.set(chosen, forKey: "folder")
        start([chosen])
    }

    func start(_ args: [String]) {
        stopServer()
        blank()
        arguments = args
        folder = nil
        port = nil
        output = ""
        errors = ""
        let resources = Bundle.main.resourceURL!
        let process = Process()
        process.executableURL = resources.appendingPathComponent("node")
        process.arguments = [resources.appendingPathComponent("app/server/index.js").path] + args + ["--no-open"]
        process.environment = environment
        process.currentDirectoryURL = URL(fileURLWithPath: NSHomeDirectory())
        let input = Pipe(), out = Pipe(), err = Pipe()
        process.standardInput = input // held open for as long as the app lives
        process.standardOutput = out
        process.standardError = err
        drain(out) { text in
            guard self.server === process, self.port == nil else { return }
            self.output += text
            self.findAddress()
        }
        drain(err) { text in
            if self.server === process { self.errors = String((self.errors + text).suffix(1500)) }
        }
        process.terminationHandler = { _ in
            // A moment for the last of stderr to arrive.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                if self.server === process { self.serverStopped() }
            }
        }
        server = process
        do {
            try process.run()
        } catch {
            errors = error.localizedDescription
            serverStopped()
        }
    }

    func drain(_ pipe: Pipe, _ take: @escaping (String) -> Void) {
        pipe.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            let text = String(decoding: data, as: UTF8.self)
            DispatchQueue.main.async { take(text) }
        }
    }

    func findAddress() {
        for line in output.components(separatedBy: "\n").dropLast() {
            if line.hasPrefix("Nexus is showing ") { folder = String(line.dropFirst(17)) }
            if line.hasPrefix("http://localhost:"), let url = URL(string: line), let found = url.port {
                port = found
                webView.load(URLRequest(url: url))
                return
            }
        }
    }

    func serverStopped() {
        server = nil
        while true {
            switch ask("Nexus stopped", errors.isEmpty ? "The server quit unexpectedly." : errors,
                       ["Try again", "Choose another folder", "Quit"]) {
            case 0: return start(arguments)
            case 1: if let chosen = chooseFolder() { return use(chosen) }
            default: return NSApp.terminate(nil)
            }
        }
    }

    func stopServer() {
        guard let process = server else { return }
        server = nil
        (process.standardInput as? Pipe)?.fileHandleForWriting.closeFile()
        process.terminate()
        let deadline = Date().addingTimeInterval(2)
        while process.isRunning && Date() < deadline { usleep(20_000) }
        if process.isRunning { kill(process.processIdentifier, SIGKILL) }
    }

    /// Lets the page write what was just typed, then calls `then(true)`. False means the person chose to stay.
    func save(then: @escaping (Bool) -> Void) {
        if port == nil { return then(true) }
        var finished = false
        let finish: (Bool) -> Void = { saved in
            if finished { return }
            finished = true
            then(saved || ask("Some text is not saved", "Nexus could not save the note you were editing.",
                              ["Stay", "Continue anyway"]) == 1)
        }
        webView.callAsyncJavaScript("return window.nexusSave ? await window.nexusSave() : true",
                                    arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let value): finish(value as? Bool ?? true)
            case .failure: finish(false)
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { finish(false) }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if port == nil {
            stopServer()
            return .terminateNow
        }
        save { ok in
            if ok { self.stopServer() }
            sender.reply(toApplicationShouldTerminate: ok)
        }
        return .terminateLater
    }

    // The red button quits, through the same save as Cmd-Q.
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        NSApp.terminate(nil)
        return false
    }

    @objc func openFolder(_ sender: Any?) {
        guard environment != nil, let chosen = chooseFolder() else { return }
        save { ok in if ok { self.use(chosen) } }
    }

    @objc func showFolder(_ sender: Any?) {
        if let folder { NSWorkspace.shared.open(URL(fileURLWithPath: folder, isDirectory: true)) }
    }

    @objc func reload(_ sender: Any?) {
        if port != nil { save { ok in if ok { self.webView.reload() } } }
    }

    @objc func actualSize(_ sender: Any?) { webView.pageZoom = 1 }
    @objc func zoomIn(_ sender: Any?) { webView.pageZoom = min(webView.pageZoom + 0.1, 3) }
    @objc func zoomOut(_ sender: Any?) { webView.pageZoom = max(webView.pageZoom - 0.1, 0.5) }

    // Only the server's own pages load in the window. Links go to the default browser.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = navigationAction.request.url, let scheme = url.scheme?.lowercased() else { return .cancel }
        if scheme == "blob" && navigationAction.shouldPerformDownload { return .download } // Save proof
        let newWindow = navigationAction.targetFrame == nil
        if !newWindow && (scheme == "about" || (scheme == "http" && url.host == "localhost" && url.port == port)) {
            return .allow
        }
        if ["http", "https", "mailto"].contains(scheme) { NSWorkspace.shared.open(url) }
        return .cancel
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        guard panel.runModal() == .OK, let url = panel.url else { return nil }
        try? FileManager.default.removeItem(at: url) // the panel has asked; a download never overwrites
        return url
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo) async -> [URL]? {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        return panel.runModal() == .OK ? panel.urls : nil
    }

    func buildMenu() {
        let bar = NSMenu()
        func menu(_ title: String) -> NSMenu {
            let item = NSMenuItem()
            let sub = NSMenu(title: title)
            item.submenu = sub
            bar.addItem(item)
            return sub
        }
        @discardableResult
        func add(_ menu: NSMenu, _ title: String, _ action: Selector, _ key: String = "",
                 _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let item = menu.addItem(withTitle: title, action: action, keyEquivalent: key)
            item.keyEquivalentModifierMask = modifiers
            return item
        }
        let app = menu("Nexus")
        add(app, "About Nexus", #selector(NSApplication.orderFrontStandardAboutPanel(_:)))
        app.addItem(.separator())
        add(app, "Hide Nexus", #selector(NSApplication.hide(_:)), "h")
        add(app, "Hide others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option])
        app.addItem(.separator())
        add(app, "Quit Nexus", #selector(NSApplication.terminate(_:)), "q")
        let file = menu("File")
        add(file, "Open folder…", #selector(openFolder(_:)), "o")
        add(file, "Show folder in Finder", #selector(showFolder(_:)))
        let edit = menu("Edit")
        add(edit, "Undo", Selector(("undo:")), "z")
        add(edit, "Redo", Selector(("redo:")), "z", [.command, .shift])
        edit.addItem(.separator())
        add(edit, "Cut", #selector(NSText.cut(_:)), "x")
        add(edit, "Copy", #selector(NSText.copy(_:)), "c")
        add(edit, "Paste", #selector(NSText.paste(_:)), "v")
        add(edit, "Select all", #selector(NSText.selectAll(_:)), "a")
        let view = menu("View")
        add(view, "Reload", #selector(reload(_:)), "r")
        view.addItem(.separator())
        add(view, "Actual size", #selector(actualSize(_:)), "0")
        add(view, "Zoom in", #selector(zoomIn(_:)), "+")
        add(view, "Zoom out", #selector(zoomOut(_:)), "-")
        view.addItem(.separator())
        add(view, "Full screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control])
        let windows = menu("Window")
        add(windows, "Minimize", #selector(NSWindow.performMiniaturize(_:)), "m")
        add(windows, "Zoom", #selector(NSWindow.performZoom(_:)))
        add(windows, "Close", #selector(NSWindow.performClose(_:)), "w")
        NSApp.mainMenu = bar
        NSApp.windowsMenu = windows
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
