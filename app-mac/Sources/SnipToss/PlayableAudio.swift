import AVFoundation
import CryptoKit
import Foundation

/// WAV files for the page's player, in a QuickTime movie. WebKit plays a WAV served by a custom scheme (or a blob) through the system's
/// WAVE reader, which reads synchronously while holding a lock that the WebKit media process needs to hand it that very data: playing,
/// pausing and seeking around can deadlock the media process, and then the whole page waits on it (it froze for good, or every player on
/// the page stopped working). Other formats, and the same WAV from a web server, do not go that way. The same samples in a QuickTime movie
/// are read by the movie reader, which does not.
///
/// The samples are copied as they are (no re-encoding: same rate, depth, float or integer), so what is heard and every time on the play
/// bar are those of the WAV; a 170 MB file takes a fraction of a second. The page asks for this version only for its player
/// (`MediaURL.playable`); the waveform still reads the WAV itself.
///
/// Cached in `cache/playable`, named by path + size + modification time (as the Windows shell's decoded images), so a changed WAV gets a
/// new copy. A copy that is used has its modification time touched; `prune` (once after startup) deletes copies unused for 30 days, the
/// least recently used beyond `maxBytes`, and temp files an interrupted copy left.
enum PlayableAudio {
    static let maxBytes: Int64 = 2 * 1024 * 1024 * 1024
    static let maxAge: TimeInterval = 30 * 24 * 3600
    static var dir: String { AppPaths.cacheDir + "/playable" }

    /// The extensions this applies to
    static func applies(to file: URL) -> Bool { file.pathExtension.lowercased() == "wav" }

    private static let lock = NSCondition()
    private static var converting: Set<String> = []

    /// The movie for a WAV file (made now if there is none yet); nil when it can't be made, and the caller serves the WAV itself. Runs on
    /// the scheme's background queue: several requests for the same file wait for one copy
    static func file(for wav: URL) -> URL? {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: wav.path),
            let size = (attributes[.size] as? NSNumber)?.int64Value, let modified = attributes[.modificationDate] as? Date
        else { return nil }
        let key = keyOf(path: wav.path, size: size, modified: modified)
        let target = URL(fileURLWithPath: dir + "/" + key + ".mov")
        lock.lock()
        while converting.contains(key) { lock.wait() }
        if FileManager.default.fileExists(atPath: target.path) {
            lock.unlock()
            try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: target.path)
            return target
        }
        converting.insert(key)
        lock.unlock()
        defer {
            lock.lock()
            converting.remove(key)
            lock.broadcast()
            lock.unlock()
        }
        let temp = URL(fileURLWithPath: target.path + "." + UUID().uuidString.prefix(8) + ".tmp.mov")
        do {
            try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try copySamples(from: wav, to: temp)
            _ = try? FileManager.default.removeItem(at: target)
            try FileManager.default.moveItem(at: temp, to: target)
            return target
        } catch {
            try? FileManager.default.removeItem(at: temp)
            Log.info("WAV not copied for playing, served as it is: \(error)")
            return nil
        }
    }

    /// Full path (by its comparison key) + size + modification time → 32 hex characters
    static func keyOf(path: String, size: Int64, modified: Date) -> String {
        let text = "\(Library.key(path))|\(size)|\(Int64((modified.timeIntervalSince1970 * 1000).rounded()))"
        return SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined().prefix(32).lowercased()
    }

    struct CopyError: Error, CustomStringConvertible {
        let description: String
    }

    /// The audio track's samples, unchanged, into a QuickTime movie
    static func copySamples(from source: URL, to output: URL) throws {
        let asset = AVURLAsset(url: source)
        guard let track = try waitFor({ try await asset.loadTracks(withMediaType: .audio) }).first else { throw CopyError(description: "no audio track") }
        let formats = try waitFor { try await track.load(.formatDescriptions) }
        let reader = try AVAssetReader(asset: asset)
        let samples = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
        samples.alwaysCopiesSampleData = false
        reader.add(samples)
        let writer = try AVAssetWriter(outputURL: output, fileType: .mov)
        let input = AVAssetWriterInput(mediaType: .audio, outputSettings: nil, sourceFormatHint: formats.first)
        input.expectsMediaDataInRealTime = false
        writer.add(input)
        guard reader.startReading() else { throw CopyError(description: "reading: \(reader.error.map { "\($0)" } ?? "?")") }
        guard writer.startWriting() else { throw CopyError(description: "writing: \(writer.error.map { "\($0)" } ?? "?")") }
        writer.startSession(atSourceTime: .zero)
        while let buffer = samples.copyNextSampleBuffer() {
            while !input.isReadyForMoreMediaData { usleep(500) }
            guard input.append(buffer) else {
                reader.cancelReading()
                writer.cancelWriting()
                throw CopyError(description: "writing: \(writer.error.map { "\($0)" } ?? "?")")
            }
        }
        input.markAsFinished()
        let finished = DispatchSemaphore(value: 0)
        writer.finishWriting { finished.signal() }
        finished.wait()
        guard reader.status == .completed else { throw CopyError(description: "reading: \(reader.error.map { "\($0)" } ?? "\(reader.status.rawValue)")") }
        guard writer.status == .completed else { throw CopyError(description: "writing: \(writer.error.map { "\($0)" } ?? "\(writer.status.rawValue)")") }
    }

    /// An async load, waited for on this (background) thread
    private static func waitFor<T>(_ work: @escaping @Sendable () async throws -> T) throws -> T {
        let done = DispatchSemaphore(value: 0)
        let box = ResultBox<T>()
        Task.detached {
            do { box.result = .success(try await work()) } catch { box.result = .failure(error) }
            done.signal()
        }
        done.wait()
        return try box.result!.get()
    }

    private final class ResultBox<T>: @unchecked Sendable {
        var result: Result<T, Error>?
    }

    /// Once after startup, in the background
    static func prune() {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: dir) else { return }
        let now = Date()
        let files = names.compactMap { name -> (path: String, modified: Date, size: Int64)? in
            let path = dir + "/" + name
            guard let a = try? fm.attributesOfItem(atPath: path), let m = a[.modificationDate] as? Date else { return nil }
            return (path, m, (a[.size] as? NSNumber)?.int64Value ?? 0)
        }.sorted { $0.modified > $1.modified }
        var total: Int64 = 0
        for f in files {
            total += f.size
            let stale = f.path.hasSuffix(".tmp.mov") ? now.timeIntervalSince(f.modified) > 24 * 3600 : now.timeIntervalSince(f.modified) > maxAge
            if stale || total > maxBytes { try? fm.removeItem(atPath: f.path) }
        }
    }
}
