import Foundation
import AVFoundation

/// Full-duplex audio pipeline:
/// - Captures 16kHz mono Int16 PCM microphone audio with energy-based VAD (zero idle token burn)
/// - Plays 24kHz mono Int16 PCM audio chunks returned by Gemini Live API with instant barge-in interrupt
public final class AudioPipeline: @unchecked Sendable {
    private let engine = AVAudioEngine()
    private let playerNode = AVAudioPlayerNode()
    private let playbackFormat: AVAudioFormat?
    private var isCapturing = false
    private var playerAttached = false
    private let vadThreshold: Float = 0.015

    public var onSpeechChunk: ((Data, Float) -> Void)?
    public var onSpeechStateChanged: ((Bool) -> Void)?
    private var wasSpeaking = false

    public init() {
        self.playbackFormat = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: 24_000,
            channels: 1,
            interleaved: false
        )
    }

    private func ensurePlayerAttached() {
        guard !playerAttached, let fmt = playbackFormat else { return }
        engine.attach(playerNode)
        engine.connect(playerNode, to: engine.mainMixerNode, format: fmt)
        playerAttached = true
    }

    public func start() throws {
        guard !isCapturing else { return }
        let inputNode = engine.inputNode
        // Enable Apple hardware Voice Processing AEC so 24kHz playback does not trigger mic VAD feedback
        try? inputNode.setVoiceProcessingEnabled(true)
        ensurePlayerAttached()

        let hwFormat = inputNode.outputFormat(forBus: 0)
        guard let targetFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: 16_000,
            channels: 1,
            interleaved: true
        ), let converter = AVAudioConverter(from: hwFormat, to: targetFormat) else {
            throw NSError(
                domain: "GravityDive.Audio",
                code: 500,
                userInfo: [NSLocalizedDescriptionKey: "Unable to create 16kHz PCM audio converter"]
            )
        }

        inputNode.installTap(onBus: 0, bufferSize: 1024, format: hwFormat) { [weak self] buffer, _ in
            guard let self else { return }
            let rms = Self.computeRMS(buffer: buffer)
            let speaking = rms >= self.vadThreshold

            if speaking != self.wasSpeaking {
                self.wasSpeaking = speaking
                self.onSpeechStateChanged?(speaking)
            }

            guard speaking else { return }

            let ratio = targetFormat.sampleRate / hwFormat.sampleRate
            let outCapacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 32
            guard let outBuffer = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: outCapacity) else {
                return
            }

            var error: NSError?
            var provided = false
            converter.convert(to: outBuffer, error: &error) { _, outStatus in
                if provided {
                    outStatus.pointee = .noDataNow
                    return nil
                }
                provided = true
                outStatus.pointee = .haveData
                return buffer
            }

            if error == nil, let channelData = outBuffer.int16ChannelData {
                let byteCount = Int(outBuffer.frameLength) * MemoryLayout<Int16>.size
                let data = Data(bytes: channelData[0], count: byteCount)
                self.onSpeechChunk?(data, rms)
            }
        }

        engine.prepare()
        try engine.start()
        isCapturing = true
    }

    /// Plays a raw 24kHz little-endian Int16 mono PCM chunk (Gemini Live output format).
    public func playPCM24k(_ pcmData: Data) {
        guard let fmt = playbackFormat, !pcmData.isEmpty else { return }
        ensurePlayerAttached()
        if !engine.isRunning {
            try? engine.start()
        }
        let sampleCount = pcmData.count / MemoryLayout<Int16>.size
        guard sampleCount > 0,
              let buffer = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(sampleCount)),
              let dst = buffer.floatChannelData?[0] else {
            return
        }
        buffer.frameLength = AVAudioFrameCount(sampleCount)
        pcmData.withUnsafeBytes { raw in
            let src = raw.bindMemory(to: Int16.self)
            for i in 0..<sampleCount {
                dst[i] = Float(src[i]) / 32768.0
            }
        }
        playerNode.scheduleBuffer(buffer, completionHandler: nil)
        if !playerNode.isPlaying {
            playerNode.play()
        }
    }

    /// Immediately flushes queued AI speech on user barge-in or emergency stop.
    public func interruptPlayback() {
        if playerAttached && playerNode.isPlaying {
            playerNode.stop()
        }
    }

    public func stop() {
        interruptPlayback()
        guard isCapturing else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        isCapturing = false
        wasSpeaking = false
    }

    private static func computeRMS(buffer: AVAudioPCMBuffer) -> Float {
        guard let data = buffer.floatChannelData?[0] else { return 0 }
        let frames = Int(buffer.frameLength)
        guard frames > 0 else { return 0 }
        var sum: Float = 0
        for i in 0..<frames {
            let s = data[i]
            sum += s * s
        }
        return sqrt(sum / Float(frames))
    }
}
