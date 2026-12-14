import Foundation

/// A real download task keeps byte progress and a bounded disk transfer. The
/// async URLSession.download API does not forward download-delegate callbacks.
final class AudioDownloadDelegate: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    private let destination: URL
    private let expectedSize: Int
    private let progress: @Sendable (Double) -> Void
    private let lock = NSLock()
    private var task: URLSessionDownloadTask?
    private var continuation: CheckedContinuation<Void, Error>?
    private var result: Result<Void, Error>?
    private var canceled = false
    private var overLimit = false

    init(destination: URL, expectedSize: Int, progress: @escaping @Sendable (Double) -> Void) {
        self.destination = destination; self.expectedSize = expectedSize; self.progress = progress
    }

    func download(_ request: URLRequest, using session: URLSession) async throws {
        try await withTaskCancellationHandler {
            try Task.checkCancellation()
            try await withCheckedThrowingContinuation { continuation in
                let transfer = session.downloadTask(with: request)
                transfer.delegate = self
                lock.lock()
                self.continuation = continuation; task = transfer
                let cancel = canceled
                lock.unlock()
                transfer.resume()
                if cancel { transfer.cancel() }
            }
        } onCancel: { self.cancel() }
    }

    private func cancel() {
        lock.lock(); canceled = true; let transfer = task; lock.unlock()
        transfer?.cancel()
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        if totalBytesWritten > expectedSize || totalBytesExpectedToWrite > expectedSize {
            lock.lock(); overLimit = true; lock.unlock()
            downloadTask.cancel()
            return
        }
        progress(min(1, max(0, Double(totalBytesWritten) / Double(expectedSize))))
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        lock.lock(); defer { lock.unlock() }
        do {
            guard !canceled else { throw CancellationError() }
            guard !overLimit, let response = downloadTask.response as? HTTPURLResponse else { throw AudioPlaybackFailure.invalidDownload }
            if response.statusCode == 401 { throw APIError.unauthorized }
            guard response.statusCode == 200 else { throw APIError.http(response.statusCode, "Couldn't download this audio. Please try again.") }
            guard try location.resourceValues(forKeys: [.fileSizeKey]).fileSize == expectedSize else { throw AudioPlaybackFailure.invalidDownload }
            // URLSession deletes its temporary file when this delegate returns.
            try FileManager.default.moveItem(at: location, to: destination)
            result = .success(())
        } catch { result = .failure(error) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock()
        let outcome: Result<Void, Error>
        if canceled { outcome = .failure(CancellationError()) }
        else if overLimit { outcome = .failure(AudioPlaybackFailure.invalidDownload) }
        else if let error { outcome = .failure(error) }
        else { outcome = result ?? .failure(AudioPlaybackFailure.invalidDownload) }
        let pending = continuation
        continuation = nil; self.task = nil
        lock.unlock()
        if case .failure = outcome { try? FileManager.default.removeItem(at: destination) }
        else { progress(1) }
        pending?.resume(with: outcome)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
