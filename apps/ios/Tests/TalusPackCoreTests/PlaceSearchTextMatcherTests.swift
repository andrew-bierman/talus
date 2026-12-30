import Testing
@testable import TalusPackCore

@Suite("Place Search Text Matcher Tests")
struct PlaceSearchTextMatcherTests {
    @Test("Tokenizes alphanumeric runs and caps at 12 tokens")
    func tokenizesAndCaps() {
        let tokens = PlaceSearchTextMatcher.tokenize("  Mt. Elbert, pass-12!  ")
        #expect(tokens == ["Mt", "Elbert", "pass", "12"])

        let many = PlaceSearchTextMatcher.tokenize("a b c d e f g h i j k l m n")
        #expect(many.count == 12)
        #expect(many.last == "l")
    }

    @Test("Matches word prefixes only, case- and diacritic-insensitively")
    func prefixMatchesWithDiacritics() {
        let name = "Café Turquoise Lake"
        let ranges = PlaceSearchTextMatcher.prefixMatchRanges(in: name, query: "cafe turq")
        #expect(ranges.map { String(name[$0]) } == ["Café", "Turq"])

        // Mid-word substring must not match FTS5 prefix highlighting.
        let midWord = PlaceSearchTextMatcher.prefixMatchRanges(in: "Leadville", query: "ville")
        #expect(midWord.isEmpty)
    }

    @Test("Prefers longest overlapping token match per word")
    func prefersLongestToken() {
        let name = "Turquoise Lake"
        let ranges = PlaceSearchTextMatcher.prefixMatchRanges(in: name, query: "tu turq")
        #expect(ranges.map { String(name[$0]) } == ["Turq"])
    }

    @Test("Empty inputs return no ranges")
    func emptyInputs() {
        #expect(PlaceSearchTextMatcher.prefixMatchRanges(in: "", query: "camp").isEmpty)
        #expect(PlaceSearchTextMatcher.prefixMatchRanges(in: "Camp Hale", query: "   !!!").isEmpty)
    }

    @Test("ASCII fast path matches case-insensitively across punctuation, digits, and line endings")
    func asciiFastPathMatchesPunctuationDigitsAndCRLF() {
        let text = "Camp-Hale_12\r\nMt. ELBERT Trailhead"
        let ranges = PlaceSearchTextMatcher.prefixMatchRanges(in: text, query: "camp 12 elb h")
        #expect(ranges.map { String(text[$0]) } == ["Camp", "H", "12", "ELB"])

        // Token longer than the word must not match.
        #expect(PlaceSearchTextMatcher.prefixMatchRanges(in: "Pass", query: "passes").isEmpty)
    }
}
