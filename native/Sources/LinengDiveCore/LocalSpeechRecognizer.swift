import Foundation
import AVFoundation
import Speech

public struct LocalSpeechOutcome: Codable, Sendable {
    public let ok: Bool
    public let transcript: String
    public let onDevice: Bool
    public let detail: String

    public init(ok: Bool, transcript: String, onDevice: Bool, detail: String) {
        self.ok = ok
        self.transcript = transcript
        self.onDevice = onDevice
        self.detail = detail
    }
}

/// On-device offline speech-to-text recognizer powered by macOS `SFSpeechRecognizer`.
/// Requires zero cloud API key (`GEMINI_API_KEY` not needed) and zero extra model downloads.
@MainActor
public final class LocalSpeechRecognizer {
    private var audioEngine: AVAudioEngine?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var activeContinuation: CheckedContinuation<LocalSpeechOutcome, Never>?
    private var hardTimer: Timer?
    private var silenceTimer: Timer?
    private var latestText: String = ""
    private var activeOnDevice: Bool = false
    private var activeMaxSeconds: Int = 7

    public init() {}

    public func stop() {
        hardTimer?.invalidate()
        hardTimer = nil
        silenceTimer?.invalidate()
        silenceTimer = nil
        audioEngine?.stop()
        audioEngine?.inputNode.removeTap(onBus: 0)
        recognitionRequest?.endAudio()
        recognitionTask?.cancel()
        audioEngine = nil
        recognitionRequest = nil
        recognitionTask = nil
    }

    private func finishActive(ok: Bool, detail: String) {
        guard let cont = activeContinuation else { return }
        activeContinuation = nil
        let cleaned = latestText.trimmingCharacters(in: .whitespacesAndNewlines)
        let onDevice = activeOnDevice
        stop()
        cont.resume(returning: LocalSpeechOutcome(
            ok: ok && !cleaned.isEmpty,
            transcript: cleaned,
            onDevice: onDevice,
            detail: detail
        ))
    }

    private func handleTimeout() {
        let hasSpeech = !latestText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        finishActive(
            ok: hasSpeech,
            detail: hasSpeech ? "Completed (timeout)" : "No speech detected within \(activeMaxSeconds)s"
        )
    }

    private func handleRecognitionCallback(transcript: String?, isFinal: Bool, errorDescription: String?) {
        guard activeContinuation != nil else { return }
        if let transcript {
            latestText = transcript
            silenceTimer?.invalidate()
            silenceTimer = nil
            if isFinal {
                finishActive(ok: true, detail: "Completed (final)")
                return
            }
            if !latestText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                silenceTimer = Timer.scheduledTimer(withTimeInterval: 1.3, repeats: false) { [weak self] _ in
                    Task { @MainActor [weak self] in
                        self?.finishActive(ok: true, detail: "Completed (silence)")
                    }
                }
            }
        }
        if let errorDescription, activeContinuation != nil {
            let hasSpeech = !latestText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            finishActive(ok: hasSpeech, detail: hasSpeech ? "Completed" : errorDescription)
        }
    }

    private func ensureSpeechAuthorized() async -> Bool {
        let current = SFSpeechRecognizer.authorizationStatus()
        if current == .authorized { return true }
        if current == .denied || current == .restricted { return false }
        return await withCheckedContinuation { cont in
            SFSpeechRecognizer.requestAuthorization { status in
                cont.resume(returning: status == .authorized)
            }
        }
    }

    public func listenOnce(timeoutSec: Int = 7, language: AppLanguage = .zh) async -> LocalSpeechOutcome {
        if activeContinuation != nil {
            finishActive(ok: false, detail: "Cancelled by new request")
        }
        stop()
        let micOk = await Permissions.requestMicrophone()
        guard micOk else {
            return LocalSpeechOutcome(ok: false, transcript: "", onDevice: false, detail: "Microphone permission not granted")
        }
        let speechOk = await ensureSpeechAuthorized()
        guard speechOk else {
            return LocalSpeechOutcome(ok: false, transcript: "", onDevice: false, detail: "Speech Recognition permission not granted")
        }

        let localeId = (language == .en) ? "en-US" : "zh-CN"
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeId)), recognizer.isAvailable else {
            return LocalSpeechOutcome(ok: false, transcript: "", onDevice: false, detail: "SFSpeechRecognizer unavailable for \(localeId)")
        }

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        let useOnDevice = recognizer.supportsOnDeviceRecognition
        if useOnDevice {
            request.requiresOnDeviceRecognition = true
        }

        let engine = AVAudioEngine()
        let inputNode = engine.inputNode
        let format = inputNode.outputFormat(forBus: 0)
        inputNode.removeTap(onBus: 0)
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            request.append(buffer)
        }

        do {
            engine.prepare()
            try engine.start()
        } catch {
            inputNode.removeTap(onBus: 0)
            return LocalSpeechOutcome(ok: false, transcript: "", onDevice: useOnDevice, detail: "AudioEngine failed: \(error.localizedDescription)")
        }

        self.audioEngine = engine
        self.recognitionRequest = request
        self.latestText = ""
        self.activeOnDevice = useOnDevice
        let clampedSec = max(3, min(20, timeoutSec))
        self.activeMaxSeconds = clampedSec

        return await withCheckedContinuation { cont in
            self.activeContinuation = cont

            self.hardTimer = Timer.scheduledTimer(withTimeInterval: Double(clampedSec), repeats: false) { [weak self] _ in
                Task { @MainActor [weak self] in
                    self?.handleTimeout()
                }
            }

            self.recognitionTask = recognizer.recognitionTask(with: request) { [weak self] result, error in
                let transcript = result?.bestTranscription.formattedString
                let isFinal = result?.isFinal ?? false
                let errDesc = error?.localizedDescription
                Task { @MainActor [weak self] in
                    self?.handleRecognitionCallback(
                        transcript: transcript,
                        isFinal: isFinal,
                        errorDescription: errDesc
                    )
                }
            }
        }
    }
}
