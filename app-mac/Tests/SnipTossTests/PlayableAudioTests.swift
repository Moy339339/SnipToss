import AVFoundation
import XCTest

@testable import SnipToss

/// The player's WAV goes to WebKit as the same samples in a QuickTime movie (PlayableAudio); the page asks for it with play=1 (MediaURL)
final class PlayableAudioTests: SnipTestCase {
    /// A mono 16-bit PCM WAV: `seconds` of a 440 Hz tone
    private func writeWav(_ path: String, seconds: Double, rate: Int = 44100) {
        let frames = Int(Double(rate) * seconds)
        var pcm = Data(capacity: frames * 2)
        for i in 0..<frames {
            let sample = Int16(sin(Double(i) * 2 * .pi * 440 / Double(rate)) * 12000)
            withUnsafeBytes(of: sample.littleEndian) { pcm.append(contentsOf: $0) }
        }
        var wav = Data()
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { wav.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { wav.append(contentsOf: $0) } }
        wav.append(contentsOf: Array("RIFF".utf8))
        u32(UInt32(36 + pcm.count))
        wav.append(contentsOf: Array("WAVEfmt ".utf8))
        u32(16)
        u16(1)
        u16(1)
        u32(UInt32(rate))
        u32(UInt32(rate * 2))
        u16(2)
        u16(16)
        wav.append(contentsOf: Array("data".utf8))
        u32(UInt32(pcm.count))
        wav.append(pcm)
        try! wav.write(to: URL(fileURLWithPath: path))
    }

    func testOnlyWavFilesAreCopied() {
        XCTAssertTrue(PlayableAudio.applies(to: URL(fileURLWithPath: "/a/take 1.wav")))
        XCTAssertTrue(PlayableAudio.applies(to: URL(fileURLWithPath: "/a/TAKE.WAV")))
        for name in ["voice.m4a", "song.mp3", "a.flac", "clip.mp4", "wav", "a.wav.txt"] {
            XCTAssertFalse(PlayableAudio.applies(to: URL(fileURLWithPath: "/a/" + name)), name)
        }
    }

    func testTheCopysNameFollowsThePathTheSizeAndTheModificationTime() {
        let when = Date(timeIntervalSince1970: 1_790_000_000.123)
        let key = PlayableAudio.keyOf(path: "/a/b.wav", size: 10, modified: when)
        XCTAssertEqual(key.count, 32)
        XCTAssertTrue(key.allSatisfy { "0123456789abcdef".contains($0) })
        XCTAssertEqual(key, PlayableAudio.keyOf(path: "/a/b.wav", size: 10, modified: when))
        XCTAssertNotEqual(key, PlayableAudio.keyOf(path: "/a/c.wav", size: 10, modified: when))
        XCTAssertNotEqual(key, PlayableAudio.keyOf(path: "/a/b.wav", size: 11, modified: when))
        XCTAssertNotEqual(key, PlayableAudio.keyOf(path: "/a/b.wav", size: 10, modified: when.addingTimeInterval(1)))
    }

    func testTheMovieHoldsTheSameSamplesForTheSameTime() throws {
        let dir = makeTempDir()
        let wav = URL(fileURLWithPath: dir + "/tone.wav")
        let mov = URL(fileURLWithPath: dir + "/tone.mov")
        writeWav(wav.path, seconds: 1.5)
        try PlayableAudio.copySamples(from: wav, to: mov)

        let asset = AVURLAsset(url: mov)
        let duration = asset.duration.seconds
        XCTAssertEqual(duration, 1.5, accuracy: 0.001)
        let track = try XCTUnwrap(asset.tracks(withMediaType: .audio).first)
        let format = try XCTUnwrap(track.formatDescriptions.first.map { CMAudioFormatDescriptionGetStreamBasicDescription($0 as! CMAudioFormatDescription)?.pointee })
        XCTAssertEqual(format?.mFormatID, kAudioFormatLinearPCM)
        XCTAssertEqual(format?.mSampleRate, 44100)
        XCTAssertEqual(format?.mChannelsPerFrame, 1)
        XCTAssertEqual(format?.mBitsPerChannel, 16)
    }

    func testAFileThatIsNotAudioIsAnError() {
        let dir = makeTempDir()
        writeText("not a sound", to: dir + "/fake.wav")
        XCTAssertThrowsError(try PlayableAudio.copySamples(from: URL(fileURLWithPath: dir + "/fake.wav"), to: URL(fileURLWithPath: dir + "/fake.mov")))
    }

    func testOnlyThePlayersAddressAsksForTheCopy() throws {
        let base = MediaURL.string(for: "/a/take.wav")
        XCTAssertTrue(MediaURL.playable(try XCTUnwrap(URL(string: base + "?v=1-2&play=1"))))
        XCTAssertTrue(MediaURL.playable(try XCTUnwrap(URL(string: base + "?play=1"))))
        XCTAssertFalse(MediaURL.playable(try XCTUnwrap(URL(string: base + "?v=1-2"))))
        XCTAssertFalse(MediaURL.playable(try XCTUnwrap(URL(string: base + "?play=0"))))
        XCTAssertFalse(MediaURL.playable(try XCTUnwrap(URL(string: base))))
        // The path is the same either way
        XCTAssertEqual(MediaURL.path(from: try XCTUnwrap(URL(string: base + "?v=1-2&play=1"))), "/a/take.wav")
    }
}

/// When the page stops answering: first the GPU process, then the page's process, each once per wait (PageWatch)
final class PageWatchTests: SnipTestCase {
    func testTheSteps() {
        XCTAssertEqual(PageWatch.step(waited: 1, endedGpu: false, endedPage: false), .wait)
        XCTAssertEqual(PageWatch.step(waited: PageWatch.gpuAfter - 0.1, endedGpu: false, endedPage: false), .wait)
        XCTAssertEqual(PageWatch.step(waited: PageWatch.gpuAfter, endedGpu: false, endedPage: false), .endGpu)
        XCTAssertEqual(PageWatch.step(waited: PageWatch.gpuAfter + 3, endedGpu: true, endedPage: false), .wait)
        XCTAssertEqual(PageWatch.step(waited: PageWatch.pageAfter, endedGpu: true, endedPage: false), .endPage)
        XCTAssertEqual(PageWatch.step(waited: PageWatch.pageAfter + 30, endedGpu: true, endedPage: true), .wait)
    }
}
