# Resumable trip-pack transfer

Publish one operator-selected trip pack on the existing server and download it from a second Talus process. Retain the existing format, offline search, and range-serving behavior. Transfer groundwork precedes native integration and avoids adding unverified Swift or Android app scaffolds.

## Implementation

1. Extract shared bounded manifest parsing and validation from verification. Add an opt-in serve flag for a pack directory. Serve the manifest and two fixed assets on the same origin. Use Go range semantics, manifest-derived ETags and no-cache revalidation.
2. Add a fetch subcommand taking the full manifest URL and a new output directory. Stage next to the destination. Resume staged bytes using Range and If-Match for that manifest. Reject mismatched and malformed range responses, enforce the manifest sizes, and verify checksums before atomically publishing. Prevent simultaneous writers to a staging directory.
3. Show the manifest link when a pack is configured and document the CLI flow. Test an interrupted transfer, resumed offset, checksum failure, and final directory usability. Run the full local suite, build the image, and run a real Leadville transfer and browser smoke test. Update the handoff and existing PR. Verify with local checks until hosted GitHub Actions runs are active.
