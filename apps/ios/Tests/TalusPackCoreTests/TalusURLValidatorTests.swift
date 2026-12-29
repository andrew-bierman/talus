import Foundation
import Testing
@testable import TalusPackCore

@Suite("TalusURLValidator")
struct TalusURLValidatorTests {
    @Test("Accepts trimmed HTTP and HTTPS URLs with non-empty host")
    func acceptsValidWebURLs() {
        #expect(TalusURLValidator.validatedWebURL("  https://example.com/pack.json?v=1  ")?.absoluteString == "https://example.com/pack.json?v=1")
        #expect(TalusURLValidator.validatedWebURL("HTTP://192.168.1.10:8090/manifest.json")?.scheme?.lowercased() == "http")
        #expect(TalusURLValidator.isWebURL("https://talus.local/api"))
    }

    @Test("Rejects empty strings, non-HTTP schemes, userinfo, missing host, and fragments")
    func rejectsUnsafeOrMalformedURLs() {
        let rejected = [
            "",
            "   \n ",
            "ftp://example.com/file",
            "file:///etc/hosts",
            "javascript:alert(1)",
            "https:///missing-host",
            "https://user:pass@example.com/pack.json",
            "https://user@example.com/pack.json",
            "https://example.com/pack.json#section"
        ]
        for raw in rejected {
            #expect(TalusURLValidator.validatedWebURL(raw) == nil)
            #expect(!TalusURLValidator.isWebURL(raw))
        }
    }
}
