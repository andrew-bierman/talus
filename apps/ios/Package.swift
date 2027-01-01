// swift-tools-version: 6.0
import Foundation
import PackageDescription

let environment = ProcessInfo.processInfo.environment
let enableMapLibre = environment["TALUS_IOS_MAPLIBRE"] == "1"
let enableOpenAPIPlugin = environment["TALUS_USE_SWIFT_OPENAPI_GENERATOR"] == "1"

var packageDependencies: [Package.Dependency] = []
var coreDependencies: [Target.Dependency] = []
var corePlugins: [Target.PluginUsage] = []
var appDependencies: [Target.Dependency] = ["TalusPackCore", "TalusCompanionCore"]
var testDependencies: [Target.Dependency] = ["TalusPackCore"]

let mapLibreTargets: [Target] = enableMapLibre
    ? [
        .binaryTarget(
            name: "MapLibreMac",
            url: "https://github.com/maplibre/maplibre-native/releases/download/macos-v7.0.0/MapLibre.dynamic.xcframework.zip",
            checksum: "0379312ae349e362c2a70a65e69963fc61440c40387b8c98bd06040b013fcd3e"
        ),
    ]
    : []

#if os(Linux)
let systemTargets: [Target] = [
    .systemLibrary(
        name: "CSQLite",
        path: "Sources/CSQLite",
        pkgConfig: "sqlite3",
        providers: [
            .apt(["libsqlite3-dev"]),
        ]
    ),
]
coreDependencies.append("CSQLite")
testDependencies.append("CSQLite")
#else
let systemTargets: [Target] = []
#endif

if enableMapLibre {
    packageDependencies.append(
        .package(
            url: "https://github.com/maplibre/maplibre-gl-native-distribution.git",
            from: "6.8.0"
        )
    )
    appDependencies.append(
        .product(
            name: "MapLibre",
            package: "maplibre-gl-native-distribution",
            condition: .when(platforms: [.iOS])
        )
    )
    // The distribution package above carries iOS slices only.
    appDependencies.append(.target(name: "MapLibreMac", condition: .when(platforms: [.macOS])))
}

if enableOpenAPIPlugin {
    packageDependencies.append(
        .package(url: "https://github.com/apple/swift-openapi-generator.git", from: "1.6.0")
    )
    packageDependencies.append(
        .package(url: "https://github.com/apple/swift-openapi-runtime.git", from: "1.7.0")
    )
    coreDependencies.append(
        .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime")
    )
    corePlugins.append(
        .plugin(name: "OpenAPIGenerator", package: "swift-openapi-generator")
    )
}

let coreExcludes: [String] = enableOpenAPIPlugin
    ? []
    : ["openapi.json", "openapi-generator-config.yaml"]

let package = Package(
    name: "TalusIOS",
    platforms: [
        .iOS(.v18),
        .macOS(.v15),
        .watchOS(.v11),
    ],
    products: [
        .library(name: "TalusPackCore", targets: ["TalusPackCore"]),
        .library(name: "TalusCompanionCore", targets: ["TalusCompanionCore"]),
        .library(name: "TalusApp", targets: ["TalusApp"]),
    ],
    dependencies: packageDependencies,
    targets: systemTargets + mapLibreTargets + [
        .target(
            name: "TalusPackCore",
            dependencies: coreDependencies,
            exclude: coreExcludes,
            swiftSettings: [
                .swiftLanguageMode(.v6),
            ],
            plugins: corePlugins
        ),
        .target(
            name: "TalusCompanionCore",
            dependencies: ["TalusPackCore"],
            swiftSettings: [
                .swiftLanguageMode(.v6),
            ]
        ),
        .target(
            name: "TalusApp",
            dependencies: appDependencies,
            swiftSettings: [
                .swiftLanguageMode(.v6),
            ]
        ),
        .testTarget(
            name: "TalusPackCoreTests",
            dependencies: testDependencies,
            swiftSettings: [
                .swiftLanguageMode(.v6),
            ]
        ),
        .testTarget(
            name: "TalusCompanionCoreTests",
            dependencies: ["TalusCompanionCore", "TalusPackCore"],
            swiftSettings: [
                .swiftLanguageMode(.v6),
            ]
        ),
        // Empty on Linux, where SwiftUI does not exist.
        .testTarget(
            name: "TalusAppTests",
            dependencies: ["TalusApp", "TalusCompanionCore", "TalusPackCore"],
            swiftSettings: [
                .swiftLanguageMode(.v6),
            ]
        ),
    ]
)
