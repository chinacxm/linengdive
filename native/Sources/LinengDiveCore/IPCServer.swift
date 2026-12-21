import Foundation
import Darwin

/// DeskDive-inspired single-writer DesktopClaim (flock runtime.lock) preventing multiple daemon instances.
public final class DesktopClaim: @unchecked Sendable {
    public let lockPath: String
    private var fd: Int32 = -1

    public init(lockPath: String = "/tmp/linengdive-\(getuid()).lock") {
        self.lockPath = lockPath
    }

    @discardableResult
    public func acquire() -> Bool {
        if fd >= 0 { return true }
        let opened = open(lockPath, O_CREAT | O_RDWR, S_IRUSR | S_IWUSR)
        guard opened >= 0 else { return false }
        if flock(opened, LOCK_EX | LOCK_NB) != 0 {
            close(opened)
            return false
        }
        fd = opened
        let pidText = "\(getpid())\n"
        ftruncate(fd, 0)
        pidText.utf8CString.withUnsafeBufferPointer { ptr in
            if let base = ptr.baseAddress {
                _ = write(fd, base, max(0, ptr.count - 1))
            }
        }
        return true
    }

    public func release() {
        if fd >= 0 {
            flock(fd, LOCK_UN)
            close(fd)
            fd = -1
        }
    }

    deinit {
        release()
    }
}

/// Lightweight line-delimited JSON-RPC 2.0 server over a 0700 Unix Domain Socket.
/// Bridges the native Swift daemon with the TypeScript Fast Brain & Antigravity plugin.
public final class IPCServer: @unchecked Sendable {
    public let socketPath: String
    private var serverFD: Int32 = -1
    private var running = false
    private let clientsLock = NSLock()
    private var clientFDs: [Int32] = []

    public var requestHandler: (@Sendable (RPCRequest) async -> RPCResponse)?

    public init(socketPath: String = "/tmp/linengdive.sock") {
        self.socketPath = socketPath
    }

    public func start() throws {
        unlink(socketPath)

        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw NSError(domain: "linengdive.IPC", code: Int(errno), userInfo: [NSLocalizedDescriptionKey: "socket() failed"])
        }

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = socketPath.utf8CString
        guard pathBytes.count <= MemoryLayout.size(ofValue: addr.sun_path) else {
            close(fd)
            throw NSError(domain: "linengdive.IPC", code: -1, userInfo: [NSLocalizedDescriptionKey: "Socket path too long"])
        }
        withUnsafeMutablePointer(to: &addr.sun_path) { ptr in
            ptr.withMemoryRebound(to: CChar.self, capacity: pathBytes.count) { dest in
                for i in 0..<pathBytes.count { dest[i] = pathBytes[i] }
            }
        }

        let bindRes = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard bindRes == 0 else {
            close(fd)
            throw NSError(domain: "linengdive.IPC", code: Int(errno), userInfo: [NSLocalizedDescriptionKey: "bind() failed"])
        }
        // P0 Security (v0.4.0): Owner-only Unix domain socket permissions (0700)
        _ = chmod(socketPath, mode_t(0o700))

        guard listen(fd, 8) == 0 else {
            close(fd)
            throw NSError(domain: "linengdive.IPC", code: Int(errno), userInfo: [NSLocalizedDescriptionKey: "listen() failed"])
        }

        serverFD = fd
        running = true

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.acceptLoop()
        }
    }

    public func stop() {
        running = false
        clientsLock.lock()
        for cfd in clientFDs { close(cfd) }
        clientFDs.removeAll()
        clientsLock.unlock()
        if serverFD >= 0 {
            close(serverFD)
            serverFD = -1
        }
        unlink(socketPath)
    }

    public func broadcastEvent(_ event: RPCEvent) {
        guard let data = try? JSONEncoder().encode(event) else { return }
        var line = data
        line.append(0x0A) // newline
        clientsLock.lock()
        let targets = clientFDs
        clientsLock.unlock()
        for cfd in targets {
            line.withUnsafeBytes { raw in
                guard let base = raw.baseAddress else { return }
                _ = write(cfd, base, raw.count)
            }
        }
    }

    private func acceptLoop() {
        while running {
            var clientAddr = sockaddr_un()
            var len = socklen_t(MemoryLayout<sockaddr_un>.size)
            let cfd = withUnsafeMutablePointer(to: &clientAddr) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    accept(serverFD, $0, &len)
                }
            }
            if cfd < 0 { continue }

            clientsLock.lock()
            clientFDs.append(cfd)
            clientsLock.unlock()

            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                self?.handleClient(fd: cfd)
            }
        }
    }

    private func handleClient(fd: Int32) {
        var buffer = Data()
        var temp = [UInt8](repeating: 0, count: 8192)
        while running {
            let n = read(fd, &temp, temp.count)
            if n <= 0 { break }
            buffer.append(contentsOf: temp[0..<n])

            while let nlIndex = buffer.firstIndex(of: 0x0A) {
                let lineData = buffer[..<nlIndex]
                buffer.removeSubrange(...nlIndex)
                guard !lineData.isEmpty else { continue }
                if let req = try? JSONDecoder().decode(RPCRequest.self, from: Data(lineData)) {
                    Task { [weak self] in
                        guard let self, let handler = self.requestHandler else { return }
                        let resp = await handler(req)
                        guard let respData = try? JSONEncoder().encode(resp) else { return }
                        var out = respData
                        out.append(0x0A)
                        out.withUnsafeBytes { raw in
                            guard let base = raw.baseAddress else { return }
                            _ = write(fd, base, raw.count)
                        }
                    }
                }
            }
        }

        clientsLock.lock()
        clientFDs.removeAll { $0 == fd }
        clientsLock.unlock()
        close(fd)
    }
}
