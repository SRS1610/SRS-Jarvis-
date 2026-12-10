// Argus for Mac. Starts the Argus API and web app on this Mac, opens Argus in the browser, and
// stops both when it quits. Built into Argus.app by build.sh; nothing here talks to the internet.
//
// Where things live:
//   ~/Library/Application Support/Argus/argus.env   the owner's settings (keys, demo mode)
//   ~/Library/Application Support/Argus/argus.db    the database
//   ~/Library/Logs/Argus/                            api.log and web.log
//   the login keychain, item "Argus"                 the master key that encrypts stored tokens
//
// Argus was called Jarvis. On its first start it moves what Jarvis left (the folder
// Application Support/Jarvis, jarvis.env, jarvis.db and the keychain item "Jarvis") to the new names.
//
// For tests: ARGUS_DATA_DIR puts the data, logs and keychain item somewhere else, and
// ARGUS_NO_BROWSER=1 keeps the browser closed.

import AppKit
import Darwin
import Security

/// Fixed ports, so the address (and what the browser keeps for it, such as a passkey) stays the same.
let webPort = 3765
let apiPort = 8765
let address = URL(string: "http://localhost:\(webPort)")!

struct LaunchError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

@main
final class ArgusApp: NSObject, NSApplicationDelegate {
    private static var keep: ArgusApp?

    static func main() {
        let app = NSApplication.shared
        let delegate = ArgusApp()
        keep = delegate  // NSApplication holds its delegate weakly
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        app.run()
    }

    private let fm = FileManager.default
    private let env = ProcessInfo.processInfo.environment
    private let resources = Bundle.main.resourceURL!
    private var dataDir = URL(fileURLWithPath: "/")
    private var logDir = URL(fileURLWithPath: "/")
    private var api: Process?
    private var web: Process?
    private var stopping = false
    private var ready = false

    private var window: NSWindow!
    private let headline = NSTextField(labelWithString: "Starting Argus…")
    private let detail = NSTextField(wrappingLabelWithString: "This takes a few seconds, a little longer the first time.")
    private let spinner = NSProgressIndicator()
    private lazy var openButton = NSButton(title: "Open Argus", target: self, action: #selector(openArgus))
    private lazy var logsButton = NSButton(title: "Show Logs", target: self, action: #selector(showLogs))

    private var settingsFile: URL { dataDir.appendingPathComponent("argus.env") }
    private var pidFile: URL { dataDir.appendingPathComponent("servers.pid") }

    // MARK: - Life cycle

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMenu()
        buildWindow()
        do {
            try prepareFolders()
            stopLeftovers()
            try startServers()
        } catch {
            fail(error.localizedDescription)
            return
        }
        waitUntilReady(deadline: Date().addingTimeInterval(120))
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window.makeKeyAndOrderFront(nil)
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationWillTerminate(_ notification: Notification) {
        stopServers()
    }

    // MARK: - Folders, settings and the key

    private func prepareFolders() throws {
        if let custom = env["ARGUS_DATA_DIR"], !custom.isEmpty {
            dataDir = URL(fileURLWithPath: custom, isDirectory: true)
            logDir = dataDir.appendingPathComponent("logs", isDirectory: true)
        } else {
            let support = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            dataDir = support.appendingPathComponent("Argus", isDirectory: true)
            let old = support.appendingPathComponent("Jarvis", isDirectory: true)
            if !fm.fileExists(atPath: dataDir.path) && fm.fileExists(atPath: old.path) {
                try fm.moveItem(at: old, to: dataDir)
            }
            logDir = fm.urls(for: .libraryDirectory, in: .userDomainMask)[0]
                .appendingPathComponent("Logs/Argus", isDirectory: true)
        }
        try fm.createDirectory(at: dataDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try fm.createDirectory(at: logDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        for (old, new) in [("jarvis.env", "argus.env"), ("jarvis.db", "argus.db"),
                           ("jarvis.db-wal", "argus.db-wal"), ("jarvis.db-shm", "argus.db-shm")] {
            let from = dataDir.appendingPathComponent(old), to = dataDir.appendingPathComponent(new)
            if fm.fileExists(atPath: from.path) && !fm.fileExists(atPath: to.path) { try fm.moveItem(at: from, to: to) }
        }
        if !fm.fileExists(atPath: settingsFile.path) {
            try fm.copyItem(at: resources.appendingPathComponent("argus.env"), to: settingsFile)
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: settingsFile.path)
        }
    }

    /// KEY=VALUE lines; blank lines and lines starting with # are ignored.
    private func readSettings() throws -> [String: String] {
        let text = try String(contentsOf: settingsFile, encoding: .utf8)
        var out: [String: String] = [:]
        for raw in text.split(whereSeparator: \.isNewline) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            guard !line.isEmpty, !line.hasPrefix("#"), let eq = line.firstIndex(of: "=") else { continue }
            let key = line[..<eq].trimmingCharacters(in: .whitespaces)
            var value = line[line.index(after: eq)...].trimmingCharacters(in: .whitespaces)
            if value.count >= 2, let q = value.first, q == value.last, q == "\"" || q == "'" {
                value = String(value.dropFirst().dropLast())
            }
            if !key.isEmpty { out[key] = value }
        }
        return out
    }

    /// The 32-byte key that encrypts stored tokens, kept in the login keychain. Losing it makes saved
    /// connections unreadable, so a keychain that cannot be read stops the start instead of making a new key.
    private func masterKey() throws -> String {
        let fallback = dataDir.appendingPathComponent("master.key")
        if let saved = try? String(contentsOf: fallback, encoding: .utf8), !saved.isEmpty {
            return saved.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let named = { (name: String) in self.env["ARGUS_DATA_DIR"].map { "\(name) (\($0))" } ?? name }
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                   kSecAttrService as String: named("Argus"),
                                   kSecAttrAccount as String: "master-key"]
        func read(_ service: String) throws -> String? {
            var found: CFTypeRef?
            var query = base
            query[kSecAttrService as String] = service
            query[kSecReturnData as String] = true
            query[kSecMatchLimit as String] = kSecMatchLimitOne
            let status = SecItemCopyMatching(query as CFDictionary, &found)
            if status == errSecSuccess, let data = found as? Data, let key = String(data: data, encoding: .utf8), !key.isEmpty {
                return key
            }
            guard status == errSecItemNotFound else {
                throw LaunchError("Argus could not read its key from your keychain (error \(status)). "
                                  + "Open Argus again and choose Always Allow when macOS asks.")
            }
            return nil
        }
        if let key = try read(named("Argus")) { return key }
        let key: String
        if let old = try read(named("Jarvis")) {
            key = old  // Argus was called Jarvis: keep its key, so saved connections stay readable
        } else {
            var bytes = [UInt8](repeating: 0, count: 32)
            guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
                throw LaunchError("This Mac could not make a random key.")
            }
            key = Data(bytes).base64EncodedString()
        }
        var item = base
        item[kSecValueData as String] = Data(key.utf8)
        item[kSecAttrLabel as String] = "Argus master key"
        if SecItemAdd(item as CFDictionary, nil) != errSecSuccess {
            // No usable keychain (rare): keep the key in a file only this user can read.
            try key.write(to: fallback, atomically: true, encoding: .utf8)
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fallback.path)
        }
        return key
    }

    // MARK: - The two servers

    private func startServers() throws {
        let settings = try readSettings()
        let key = try masterKey()
        for (port, what) in [(webPort, "the web app"), (apiPort, "the API")] where portInUse(port) {
            throw LaunchError("Port \(port), which Argus uses for \(what), is taken by another program. "
                              + "Close that program, then open Argus again.")
        }

        var base: [String: String] = ["HOME": NSHomeDirectory(), "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
                                      "LANG": env["LANG"] ?? "en_US.UTF-8", "TMPDIR": NSTemporaryDirectory()]
        if let user = env["USER"] { base["USER"] = user }

        // Defaults, then the owner's settings, then what must match this app's addresses and files.
        var apiEnv = base
        apiEnv.merge(["ENV": "dev", "DEMO_MODE": "true", "OWNER_TIMEZONE": TimeZone.current.identifier,
                      "RETENTION_DAYS": "30"]) { $1 }
        apiEnv.merge(settings.filter { !$0.value.isEmpty }) { $1 }
        apiEnv.merge(["FRONTEND_URL": address.absoluteString, "BASE_URL": "\(address.absoluteString)/api",
                      "API_URL": "http://127.0.0.1:\(apiPort)", "DATABASE_URL": "sqlite:///./argus.db",
                      "REDIS_URL": "", "MASTER_KEY": key, "ARGUS_NO_ENV_FILE": "1", "TRUST_PROXY": "false",
                      "PYTHONDONTWRITEBYTECODE": "1", "PYTHONNOUSERSITE": "1"]) { $1 }

        let apiProcess = Process()
        apiProcess.executableURL = resources.appendingPathComponent("python/bin/python3")
        apiProcess.arguments = ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(apiPort),
                                "--log-level", "warning"]
        apiProcess.currentDirectoryURL = dataDir
        apiProcess.environment = apiEnv
        try attachLog(apiProcess, "api.log")
        apiProcess.terminationHandler = { [weak self] p in DispatchQueue.main.async { self?.stopped("The Argus API", p, "api.log") } }

        var webEnv = base
        webEnv.merge(["NODE_ENV": "production", "NEXT_TELEMETRY_DISABLED": "1", "PORT": String(webPort),
                      "HOSTNAME": "127.0.0.1", "API_URL": "http://127.0.0.1:\(apiPort)"]) { $1 }
        let webDir = resources.appendingPathComponent("web", isDirectory: true)
        let webProcess = Process()
        webProcess.executableURL = resources.appendingPathComponent("node")
        webProcess.arguments = [webDir.appendingPathComponent("server.js").path]
        webProcess.currentDirectoryURL = webDir
        webProcess.environment = webEnv
        try attachLog(webProcess, "web.log")
        webProcess.terminationHandler = { [weak self] p in DispatchQueue.main.async { self?.stopped("The Argus web app", p, "web.log") } }

        stopping = false
        try apiProcess.run()
        api = apiProcess
        try webProcess.run()
        web = webProcess
        try? "\(apiProcess.processIdentifier) \(webProcess.processIdentifier)\n".write(to: pidFile, atomically: true, encoding: .utf8)
    }

    /// Output goes to a log file that is started afresh once it passes 5 MB.
    private func attachLog(_ process: Process, _ name: String) throws {
        let file = logDir.appendingPathComponent(name)
        if let size = (try? fm.attributesOfItem(atPath: file.path))?[.size] as? Int, size > 5_000_000 {
            try? fm.removeItem(at: logDir.appendingPathComponent(name + ".1"))
            try? fm.moveItem(at: file, to: logDir.appendingPathComponent(name + ".1"))
        }
        if !fm.fileExists(atPath: file.path) { fm.createFile(atPath: file.path, contents: nil) }
        let handle = try FileHandle(forWritingTo: file)
        handle.seekToEndOfFile()
        handle.write(Data("\n--- \(Date()) Argus is starting\n".utf8))
        process.standardOutput = handle
        process.standardError = handle
    }

    private func stopServers() {
        stopping = true
        for p in [web, api].compactMap({ $0 }) where p.isRunning { p.terminate() }
        let deadline = Date().addingTimeInterval(6)
        while [web, api].contains(where: { $0?.isRunning == true }), Date() < deadline { usleep(100_000) }
        for p in [web, api].compactMap({ $0 }) where p.isRunning { kill(p.processIdentifier, SIGKILL) }
        api = nil
        web = nil
        try? fm.removeItem(at: pidFile)
    }

    /// Servers from a run that did not end cleanly (a crash, a forced quit) still hold the ports. Stop them,
    /// but only processes whose program is inside this app.
    private func stopLeftovers() {
        guard let text = try? String(contentsOf: pidFile, encoding: .utf8) else { return }
        for pid in text.split(separator: " ").compactMap({ Int32($0.trimmingCharacters(in: .whitespacesAndNewlines)) }) {
            if program(of: pid).hasPrefix(resources.path) {
                kill(pid, SIGTERM)
                usleep(500_000)
                kill(pid, SIGKILL)
            }
        }
        try? fm.removeItem(at: pidFile)
    }

    /// The program a process runs, as `ps` reports it ("" when there is no such process).
    private func program(of pid: Int32) -> String {
        let ps = Process()
        ps.executableURL = URL(fileURLWithPath: "/bin/ps")
        ps.arguments = ["-p", String(pid), "-o", "comm="]
        let pipe = Pipe()
        ps.standardOutput = pipe
        ps.standardError = FileHandle.nullDevice
        guard (try? ps.run()) != nil else { return "" }
        let out = pipe.fileHandleForReading.readDataToEndOfFile()
        ps.waitUntilExit()
        return String(decoding: out, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func stopped(_ name: String, _ process: Process, _ log: String) {
        // Only the servers of this run count: one stopped by Restart or Quit is expected.
        guard !stopping, process === api || process === web else { return }
        stopping = true
        stopServers()
        fail("\(name) stopped unexpectedly (exit code \(process.terminationStatus)).\n\n" + tail(of: log))
    }

    private func waitUntilReady(deadline: Date) {
        guard !stopping, !ready else { return }
        check("http://127.0.0.1:\(apiPort)/health") { [weak self] apiUp in
            self?.check("http://127.0.0.1:\(webPort)/login") { webUp in
                guard let self, !self.stopping else { return }
                if apiUp && webUp {
                    self.becameReady()
                } else if Date() > deadline {
                    self.stopServers()
                    self.fail("Argus did not start within two minutes.\n\n" + self.tail(of: "api.log"))
                } else {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.waitUntilReady(deadline: deadline) }
                }
            }
        }
    }

    private func check(_ url: String, then: @escaping (Bool) -> Void) {
        var request = URLRequest(url: URL(string: url)!)
        request.timeoutInterval = 2
        URLSession.shared.dataTask(with: request) { _, response, _ in
            let ok = (response as? HTTPURLResponse)?.statusCode == 200
            DispatchQueue.main.async { then(ok) }
        }.resume()
    }

    private func becameReady() {
        ready = true
        spinner.stopAnimation(nil)
        spinner.isHidden = true
        headline.stringValue = "Argus is running"
        detail.stringValue = "Argus is open in your browser at \(address.absoluteString). Keep this app running while "
            + "you use it: closing this window keeps Argus on, and quitting (⌘Q) stops it. Chrome works best for voice."
        openButton.isEnabled = true
        fit()
        if env["ARGUS_NO_BROWSER"] != "1" { openArgus() }
    }

    /// Grow or shrink the window to its text.
    private func fit() {
        guard let root = window.contentView else { return }
        root.layoutSubtreeIfNeeded()
        window.setContentSize(root.fittingSize)
    }

    private func fail(_ message: String) {
        ready = false
        spinner.stopAnimation(nil)
        spinner.isHidden = true
        headline.stringValue = "Argus could not start"
        detail.stringValue = message
        openButton.isEnabled = false
        fit()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    private func tail(of log: String, lines: Int = 6) -> String {
        guard let text = try? String(contentsOf: logDir.appendingPathComponent(log), encoding: .utf8) else { return "" }
        return text.split(separator: "\n").suffix(lines).joined(separator: "\n")
    }

    private func portInUse(_ port: Int) -> Bool {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { Darwin.close(fd) }
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = in_port_t(UInt16(port).bigEndian)
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        let result = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        return result == 0
    }

    // MARK: - Commands

    /// Chrome when it is installed, because its speech recognition is the most dependable; otherwise the default browser.
    @objc func openArgus() {
        guard ready else { return }
        let ws = NSWorkspace.shared
        if let chrome = ws.urlForApplication(withBundleIdentifier: "com.google.Chrome") {
            ws.open([address], withApplicationAt: chrome, configuration: NSWorkspace.OpenConfiguration())
        } else {
            ws.open(address)
        }
    }

    @objc func showLogs() {
        NSWorkspace.shared.activateFileViewerSelecting([logDir])
    }

    @objc func editSettings() {
        let ws = NSWorkspace.shared
        if let editor = ws.urlForApplication(withBundleIdentifier: "com.apple.TextEdit") {
            ws.open([settingsFile], withApplicationAt: editor, configuration: NSWorkspace.OpenConfiguration())
        } else {
            ws.activateFileViewerSelecting([settingsFile])
        }
    }

    @objc func restart() {
        stopServers()
        ready = false
        headline.stringValue = "Restarting Argus…"
        detail.stringValue = "Reading your settings again."
        openButton.isEnabled = false
        spinner.isHidden = false
        spinner.startAnimation(nil)
        do {
            try startServers()
        } catch {
            fail(error.localizedDescription)
            return
        }
        waitUntilReady(deadline: Date().addingTimeInterval(120))
    }

    // MARK: - Menu and window

    private func buildMenu() {
        let bar = NSMenu()
        let appItem = NSMenuItem()
        bar.addItem(appItem)
        let menu = NSMenu(title: "Argus")
        menu.addItem(withTitle: "About Argus", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        menu.addItem(.separator())
        for (title, action, key) in [("Open Argus in Browser", #selector(openArgus), "o"),
                                     ("Edit Settings…", #selector(editSettings), ","),
                                     ("Restart Argus", #selector(restart), "r"),
                                     ("Show Logs", #selector(showLogs), "")] {
            let item = menu.addItem(withTitle: title, action: action, keyEquivalent: key)
            item.target = self
        }
        menu.addItem(.separator())
        menu.addItem(withTitle: "Hide Argus", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        menu.addItem(withTitle: "Quit Argus", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = menu
        let windowItem = NSMenuItem()
        bar.addItem(windowItem)
        let windowMenu = NSMenu(title: "Window")
        windowMenu.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowMenu.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowItem.submenu = windowMenu
        NSApp.mainMenu = bar
        NSApp.windowsMenu = windowMenu
    }

    private func buildWindow() {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 480, height: 200),
                          styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "Argus"
        window.isReleasedWhenClosed = false

        let icon = NSImageView(image: NSApp.applicationIconImage)
        icon.imageScaling = .scaleProportionallyUpOrDown
        icon.translatesAutoresizingMaskIntoConstraints = false
        icon.widthAnchor.constraint(equalToConstant: 72).isActive = true
        icon.heightAnchor.constraint(equalToConstant: 72).isActive = true

        headline.font = .systemFont(ofSize: 17, weight: .semibold)
        detail.font = .systemFont(ofSize: 13)
        detail.textColor = .secondaryLabelColor
        detail.isSelectable = true
        detail.preferredMaxLayoutWidth = 340
        detail.setContentCompressionResistancePriority(.required, for: .vertical)
        spinner.style = .spinning
        spinner.controlSize = .small
        spinner.startAnimation(nil)

        let titleRow = NSStackView(views: [headline, spinner])
        titleRow.spacing = 8
        let text = NSStackView(views: [titleRow, detail])
        text.orientation = .vertical
        text.alignment = .leading
        text.spacing = 6
        text.translatesAutoresizingMaskIntoConstraints = false
        text.widthAnchor.constraint(equalToConstant: 340).isActive = true

        let top = NSStackView(views: [icon, text])
        top.alignment = .top
        top.spacing = 16

        openButton.bezelStyle = .rounded
        openButton.keyEquivalent = "\r"
        openButton.isEnabled = false
        logsButton.bezelStyle = .rounded
        let buttons = NSStackView()
        buttons.addView(logsButton, in: .trailing)
        buttons.addView(openButton, in: .trailing)
        buttons.spacing = 8

        let root = NSStackView(views: [top, buttons])
        root.orientation = .vertical
        root.alignment = .leading
        root.spacing = 20
        root.edgeInsets = NSEdgeInsets(top: 20, left: 20, bottom: 20, right: 20)
        buttons.translatesAutoresizingMaskIntoConstraints = false
        buttons.widthAnchor.constraint(equalTo: top.widthAnchor).isActive = true

        window.contentView = root
        window.setContentSize(root.fittingSize)
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
}
