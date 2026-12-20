// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "CapgoCapacitorNotifications",
    platforms: [.iOS(.v16)],
    products: [
        .library(
            name: "CapgoCapacitorNotifications",
            targets: ["CapgoNotificationsPlugin"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor.git", from: "9.0.0")
    ],
    targets: [
        .target(
            name: "CapgoNotificationsPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor")
            ],
            path: "ios/Sources/CapgoNotificationsPlugin")
    ]
)
