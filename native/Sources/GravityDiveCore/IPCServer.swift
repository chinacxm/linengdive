import Foundation
import Darwin

/// Lightweight line-delimited JSON-RPC 2.0 server over a Unix Domain Socket.
/// Bridges the native Swift daemon with the TypeScript Fast Brain & Antigravity plugin.
public final class IPCServer: @unchecked Sendable {
    public let socketPath: String
    private var serverFD: Int32 = -1
    private var running = false
    private let clientsLock = NSLock()
    private var clientFDs: [Int32] = []

    public var requestHandler: (@Sendable (RPCRequest) async -> RPCResponse)?

    public init(socketPath: String = "/tmp/gravity-dive.sock") {
        self.socketPath = socketPath
    }

    public func start() throws {
        unlink(socketPath)

        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw NSError(domain: "GravityDive.IPC", code: Int(errno), userInfo: [NSLocalizedDescriptionKey: "socket() failed"])
        }

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = socketPath.utf8CString
        guard pathBytes.count <= MemoryLayout.size(ofValue: addr.sun_path) else {
            close(fd)
            throw NSError(domain: "GravityDive.IPC", code: -1, userInfo: [NSLocalizedDescriptionKey: "Socket path too long"])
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
            throw NSError(domain: "GravityDive.IPC", code: Int(errno), userInfo: [NSLocalizedDescriptionKey: "bind() failed"])
        }

        guard listen(fd, 8) == 0 else {
            close(fd)
            throw NSError(domain: "GravityDive.IPC", code: Int(errno), userInfo: [NSLocalizedDescriptionKey: "listen() failed"])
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
