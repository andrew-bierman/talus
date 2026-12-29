import Foundation
import Testing
@testable import TalusPackCore

@Suite("TransferProgress")
struct TransferProgressTests {
    @Test("fractionCompleted clamps zero/negative totals, negative progress, and overshoots")
    func fractionCompletedBounds() {
        #expect(TransferProgress(completedBytes: 0, totalBytes: 0, currentFile: "manifest.json").fractionCompleted == 0)
        #expect(TransferProgress(completedBytes: 50, totalBytes: -10, currentFile: "manifest.json").fractionCompleted == 0)
        #expect(TransferProgress(completedBytes: -20, totalBytes: 100, currentFile: "map.pmtiles").fractionCompleted == 0)
        #expect(TransferProgress(completedBytes: 25, totalBytes: 100, currentFile: "map.pmtiles").fractionCompleted == 0.25)
        #expect(TransferProgress(completedBytes: 150, totalBytes: 100, currentFile: "search.sqlite").fractionCompleted == 1)
    }
}
