import SwiftData
import SwiftUI

@main
struct GtdApp: App {
    @StateObject private var store: GtdStore
    @StateObject private var audio: AudioPlaybackController
    private let container: ModelContainer

    init() {
        let schema = Schema([
            LocalProject.self,
            LocalTask.self,
            PendingMutation.self,
            SyncMeta.self,
        ])
        let configuration = ModelConfiguration(
            "GtdLocal",
            isStoredInMemoryOnly: false
        )
        let container: ModelContainer
        do {
            container = try ModelContainer(for: schema, configurations: [configuration])
        } catch {
            fatalError("SwiftData container failed: \(error)")
        }
        self.container = container

        PomodoroSound.prepare()
        let auth = AuthService()
        let store = GtdStore(auth: auth)
        store.attach(modelContext: container.mainContext)
        _store = StateObject(wrappedValue: store)
        let audio = AudioPlaybackController(library: AudioLibrary(), downloader: store.api)
        if auth.isSignedIn { audio.restore() } else { audio.signOut() }
        _audio = StateObject(wrappedValue: audio)
    }

    var body: some Scene {
        WindowGroup {
            RootView(store: store)
                .modelContainer(container)
                .environmentObject(audio)
        }
    }
}

struct RootView: View {
    @ObservedObject var store: GtdStore
    @ObservedObject private var auth: AuthService
    @EnvironmentObject private var audio: AudioPlaybackController
    @Environment(\.scenePhase) private var scenePhase

    init(store: GtdStore) {
        self.store = store
        _auth = ObservedObject(wrappedValue: store.auth)
    }

    var body: some View {
        Group {
            if auth.isSignedIn {
                HomeView(store: store)
            } else {
                LoginView(auth: auth)
            }
        }
        .onChange(of: auth.isSignedIn) { _, signedIn in
            if signedIn {
                audio.restore()
                Task { await store.bootstrap() }
            } else {
                audio.signOut()
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { audio.enterBackground() }
            else if phase == .inactive { audio.persist() }
        }
    }
}
