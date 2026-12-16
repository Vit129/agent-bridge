import AppKit
import Foundation

@main
struct StatusTitleImageMain {
    static func main() throws {
        let iconURL = URL(fileURLWithPath: CommandLine.arguments[1])
        let icons = ProviderIcons(resource: iconURL)
        let now = Date(timeIntervalSince1970: 1_795_867_200)
        let calendar = Calendar(identifier: .gregorian)
        let clock = QuotaClock(now: now, calendar: calendar, use12HourClock: false, showTimeRemaining: false)
        let thresholds = StatusTitle.Thresholds()

        let w5h = QuotaWindow(short: "5h", remaining: 25, resetsAt: now.timeIntervalSince1970 + 3600, state: "live")
        let w7d = QuotaWindow(short: "7d", remaining: 55, resetsAt: now.timeIntervalSince1970 + 86400, state: "live")
        let wMon = QuotaWindow(short: "monthly", remaining: 90, resetsAt: nil, state: "live")

        let titles = [
            StatusTitle(
                provider: "claude",
                session: StatusTitle.Line(w5h, thresholds: thresholds, clock: clock),
                longest: StatusTitle.Line(w7d, thresholds: thresholds, clock: clock)
            ),
            StatusTitle(
                provider: "aider",
                session: nil,
                longest: StatusTitle.Line(wMon, thresholds: thresholds, clock: clock)
            ),
        ]

        let primaryFont = NSFont.systemFont(ofSize: 11, weight: .medium)
        let secondaryFont = NSFont.systemFont(ofSize: 9)
        let fullImage = StatusTitleImage.render(
            titles: titles, compact: false, icons: icons,
            primaryFont: primaryFont, secondaryFont: secondaryFont
        )
        let compactImage = StatusTitleImage.render(
            titles: titles, compact: true, icons: icons,
            primaryFont: primaryFont, secondaryFont: secondaryFont
        )

        let pixelW = max(1, Int(ceil(fullImage.size.width * 2)))
        let pixelH = max(1, Int(ceil(fullImage.size.height * 2)))
        let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: pixelW, pixelsHigh: pixelH,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
        )!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        fullImage.draw(
            in: NSRect(x: 0, y: 0, width: pixelW, height: pixelH),
            from: .zero, operation: .sourceOver, fraction: 1
        )
        NSGraphicsContext.restoreGraphicsState()

        var nonZeroPixels = 0
        for y in 0..<pixelH {
            for x in 0..<pixelW where (rep.colorAt(x: x, y: y)?.alphaComponent ?? 0) > 0.05 {
                nonZeroPixels += 1
            }
        }

        let payload: [String: Any] = [
            "width": fullImage.size.width,
            "height": fullImage.size.height,
            "isTemplate": fullImage.isTemplate,
            "nonZeroPixels": nonZeroPixels,
            "compactWidth": compactImage.size.width,
        ]
        let json = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
        print(String(data: json, encoding: .utf8)!)
    }
}
