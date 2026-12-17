import Cocoa
import WebKit

private let smokeMode = CommandLine.arguments.contains("--smoke")
private let smokeTimeoutSeconds: TimeInterval = 20

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var pollTimer: Timer?
    private var smokeStartedAt: Date?
    private var smokeInFlight = false
    private var smokeFinished = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        let style: NSWindow.StyleMask = [.titled, .closable, .miniaturizable, .resizable]
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1000, height: 740),
            styleMask: style,
            backing: .buffered,
            defer: false
        )
        window.title = "Tide"
        window.center()

        let config = WKWebViewConfiguration()
        webView = WKWebView(frame: .zero, configuration: config)
        webView.translatesAutoresizingMaskIntoConstraints = false

        guard let contentView = window.contentView else {
            fputs("missing content view\n", stderr)
            exit(1)
        }
        contentView.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: contentView.topAnchor),
            webView.bottomAnchor.constraint(equalTo: contentView.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: contentView.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: contentView.trailingAnchor),
        ])

        guard let resources = Bundle.main.resourceURL else {
            fputs("missing Resources bundle URL\n", stderr)
            exit(1)
        }
        let indexURL = resources.appendingPathComponent("index.html")
        guard FileManager.default.fileExists(atPath: indexURL.path) else {
            fputs("missing Resources/index.html\n", stderr)
            exit(1)
        }
        webView.loadFileURL(indexURL, allowingReadAccessTo: resources)

        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)

        if smokeMode {
            smokeStartedAt = Date()
            pollTimer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in
                self?.pollSmoke()
            }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    private func pollSmoke() {
        if smokeFinished || smokeInFlight { return }
        guard let started = smokeStartedAt else { return }
        if Date().timeIntervalSince(started) >= smokeTimeoutSeconds {
            finishSmoke(error: "smoke timed out after \(Int(smokeTimeoutSeconds))s")
            return
        }

        smokeInFlight = true
        webView.evaluateJavaScript("window.tide?.ready") { [weak self] result, _ in
            guard let self = self else { return }
            if self.smokeFinished {
                self.smokeInFlight = false
                return
            }
            let ready = (result as? Bool) == true
            if !ready {
                self.smokeInFlight = false
                return
            }

            self.webView.evaluateJavaScript("JSON.stringify(window.tide.smoke())") { result, error in
                defer { self.smokeInFlight = false }
                if self.smokeFinished { return }
                if let error = error {
                    self.finishSmoke(error: String(describing: error))
                    return
                }
                guard let json = result as? String else {
                    self.finishSmoke(error: "smoke() did not return a JSON string")
                    return
                }
                print(json)
                fflush(stdout)

                guard
                    let data = json.data(using: .utf8),
                    let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                    let ok = obj["ok"] as? Bool
                else {
                    self.finishSmoke(error: "smoke JSON missing boolean ok")
                    return
                }

                self.pollTimer?.invalidate()
                self.pollTimer = nil
                self.smokeFinished = true
                exit(ok ? 0 : 1)
            }
        }
    }

    private func finishSmoke(error: String) {
        smokeFinished = true
        pollTimer?.invalidate()
        pollTimer = nil
        fputs(error + "\n", stderr)
        exit(1)
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
