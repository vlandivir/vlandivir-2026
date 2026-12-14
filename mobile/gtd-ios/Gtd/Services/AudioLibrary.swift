import Foundation
import Combine
import CryptoKit

struct DownloadedAudio: Codable, Identifiable, Equatable {
    var attachment: GtdAttachmentDTO
    var downloadedAt: Date
    var position: TimeInterval = 0
    var duration: TimeInterval = 0
    var repeating = false
    var id: String { attachment.id }
}

private struct AudioLibraryIndex: Codable {
    var selectedID: String?
    var tracks: [DownloadedAudio] = []
}

/// App-owned persistent files. Original filenames are metadata, never filesystem paths.
@MainActor
final class AudioLibrary: ObservableObject {
    @Published private(set) var tracks: [DownloadedAudio] = []
    @Published private(set) var errorMessage: String?
    private(set) var selectedID: String?
    let root: URL
    private var indexURL: URL { root.appendingPathComponent("library.json") }

    init(root: URL? = nil) {
        self.root = root ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("GtdAudio", isDirectory: true)
        do {
            try prepareDirectory()
            if FileManager.default.fileExists(atPath: indexURL.path) {
                let index = try JSONDecoder().decode(AudioLibraryIndex.self, from: Data(contentsOf: indexURL))
                // Reject duplicates/corrupt entries and prune missing or incomplete files.
                var seen = Set<String>()
                tracks = index.tracks.filter { track in
                    guard seen.insert(track.id).inserted, track.attachment.format == .audio,
                          track.attachment.size > 0, track.attachment.size <= maxAudioAttachmentBytes,
                          track.position.isFinite, track.duration.isFinite else { return false }
                    return fileSize(at: path(for: track.id)) == track.attachment.size
                }
                selectedID = tracks.contains(where: { $0.id == index.selectedID }) ? index.selectedID : nil
            }
            try removeOrphans()
            try save()
        } catch {
            errorMessage = "Couldn't read downloaded audio. You can remove downloads in Settings and try again."
        }
    }

    var totalBytes: Int64 { tracks.reduce(0) { $0 + Int64($1.attachment.size) } }
    func track(_ id: String) -> DownloadedAudio? { tracks.first { $0.id == id } }
    func fileURL(_ id: String) -> URL? {
        guard let record = track(id), fileSize(at: path(for: id)) == record.attachment.size else { return nil }
        return path(for: id)
    }

    func stagingURL() throws -> URL {
        try prepareDirectory()
        return root.appendingPathComponent("\(UUID().uuidString).partial")
    }

    func commit(_ temporary: URL, attachment: GtdAttachmentDTO) throws {
        guard temporary.deletingLastPathComponent().standardizedFileURL == root.standardizedFileURL,
              temporary.pathExtension == "partial", attachment.format == .audio,
              attachment.size > 0, attachment.size <= maxAudioAttachmentBytes,
              fileSize(at: temporary) == attachment.size else { throw AudioPlaybackFailure.invalidDownload }
        if fileURL(attachment.id) != nil {
            try FileManager.default.removeItem(at: temporary)
            return
        }
        let destination = path(for: attachment.id)
        if FileManager.default.fileExists(atPath: destination.path) { try FileManager.default.removeItem(at: destination) }
        try FileManager.default.moveItem(at: temporary, to: destination)
        do {
            try protect(destination)
            let previous = tracks
            tracks.removeAll { $0.id == attachment.id }
            tracks.insert(DownloadedAudio(attachment: attachment, downloadedAt: .now), at: 0)
            do { try save() }
            catch { tracks = previous; throw error }
        } catch {
            try? FileManager.default.removeItem(at: destination)
            throw error
        }
    }

    func remember(id: String, position: TimeInterval, duration: TimeInterval, repeating: Bool, select: Bool = true) throws {
        guard let index = tracks.firstIndex(where: { $0.id == id }) else { return }
        let safeDuration = duration.isFinite ? max(0, duration) : 0
        tracks[index].duration = safeDuration
        tracks[index].position = position.isFinite ? max(0, min(position, safeDuration)) : 0
        tracks[index].repeating = repeating
        if select { selectedID = id }
        try save()
    }

    func remove(_ id: String) throws {
        let file = path(for: id)
        if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
        tracks.removeAll { $0.id == id }
        if selectedID == id { selectedID = nil }
        try save()
    }

    func clear() throws {
        tracks = []; selectedID = nil
        try prepareDirectory()
        // Store an empty index first: interruption cannot resurrect an old selection.
        try save()
        for file in try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) where file != indexURL {
            try FileManager.default.removeItem(at: file)
        }
        errorMessage = nil
    }

    private func path(for id: String) -> URL {
        let hash = SHA256.hash(data: Data(id.utf8)).map { String(format: "%02x", $0) }.joined()
        return root.appendingPathComponent("\(hash).mp3")
    }
    private func fileSize(at url: URL) -> Int? { try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize }
    private func prepareDirectory() throws {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        var url = root
        var values = URLResourceValues(); values.isExcludedFromBackup = true
        try url.setResourceValues(values)
        try protect(root)
    }
    private func protect(_ url: URL) throws {
        #if os(iOS)
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: url.path)
        #endif
    }
    private func save() throws {
        let data = try JSONEncoder().encode(AudioLibraryIndex(selectedID: selectedID, tracks: tracks))
        try data.write(to: indexURL, options: .atomic)
        try protect(indexURL)
        errorMessage = nil
    }
    private func removeOrphans() throws {
        let retained = Set(tracks.map { path(for: $0.id).lastPathComponent })
        for file in try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) {
            if file.pathExtension == "partial" || (file.pathExtension == "mp3" && !retained.contains(file.lastPathComponent)) {
                try FileManager.default.removeItem(at: file)
            }
        }
    }
}
