// swift-tools-version:5.9
// EventKit → JSON exporter for the dashboard calendar. Build: swift build -c release
import Foundation
import PackageDescription

// Embed Info.plist in the binary (__TEXT,__info_plist) so TCC can show the Calendars prompt
// for a command-line tool and has a usage string and bundle id to attribute the grant to.
let infoPlist = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Info.plist").path

let package = Package(
    name: "calendar-export",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(
            name: "calendar-export",
            path: "Sources/calendar-export",
            linkerSettings: [
                .unsafeFlags(["-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", infoPlist]),
            ]
        ),
    ]
)
