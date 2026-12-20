import Foundation
import AVFoundation

/// Captures 16kHz mono PCM microphone audio with lightweight energy-based VAD
/// so idle silence never streams wasted tokens to Gemini Live API.
public final class AudioPipeline: @unchecked Sendable {
    private let engine = AVAudioEngine()
    private var isCapturing = false
    private let vadThreshold: Float = 0.015

    public var onSpeechChunk: ((Data, Float) -> Void)?
    public var onSpeechStateChanged: ((Bool) -> Void)?
    private var wasSpeaking = false

    public init() {}

    public func start() throws {
        guard !isCapturing else { return }
        let inputNode = engine.inputNode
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

    public func stop() {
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
