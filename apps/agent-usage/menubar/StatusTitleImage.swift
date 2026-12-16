import AppKit

enum StatusTitleImage {
    static func attributedLine(_ line: StatusTitle.Line, compact: Bool, font: NSFont) -> NSAttributedString {
        guard let badge = line.badge else {
            return NSAttributedString(
                string: line.text(compact: compact),
                attributes: [.font: font, .foregroundColor: NSColor.labelColor]
            )
        }
        let badgeColor: NSColor = badge == .critical ? .systemRed : .systemOrange
        if compact {
            return NSAttributedString(
                string: line.amount,
                attributes: [.font: font, .foregroundColor: badgeColor]
            )
        }
        let result = NSMutableAttributedString(
            string: "\(line.label) ",
            attributes: [.font: font, .foregroundColor: NSColor.labelColor]
        )
        result.append(NSAttributedString(
            string: line.amount,
            attributes: [.font: font, .foregroundColor: badgeColor]
        ))
        if let suffix = line.resetSuffix {
            result.append(NSAttributedString(
                string: " \(suffix)",
                attributes: [.font: font, .foregroundColor: NSColor.labelColor]
            ))
        }
        return result
    }

    static func measureColumn(
        _ title: StatusTitle,
        compact: Bool,
        icons: ProviderIcons,
        primaryFont: NSFont,
        secondaryFont: NSFont
    ) -> CGFloat {
        let iconWidth: CGFloat
        if icons.template(for: title.provider) != nil {
            iconWidth = 11
        } else {
            let monogram = NSAttributedString(
                string: ProviderIcons.monogram(for: title.provider),
                attributes: [.font: primaryFont, .foregroundColor: NSColor.labelColor]
            )
            iconWidth = ceil(monogram.size().width)
        }
        let sessionWidth = title.session.map {
            3 + ceil(attributedLine($0, compact: compact, font: primaryFont).size().width)
        } ?? 0
        let bottomAttr = title.longest.map {
            attributedLine($0, compact: compact, font: secondaryFont)
        } ?? NSAttributedString(string: " ", attributes: [.font: secondaryFont, .foregroundColor: NSColor.labelColor])
        return max(iconWidth + sessionWidth, ceil(bottomAttr.size().width))
    }

    static func render(
        titles: [StatusTitle],
        compact: Bool,
        icons: ProviderIcons,
        primaryFont: NSFont,
        secondaryFont: NSFont,
        spacing: CGFloat = 8,
        height: CGFloat = 22
    ) -> NSImage {
        let widths = titles.map {
            measureColumn($0, compact: compact, icons: icons, primaryFont: primaryFont, secondaryFont: secondaryFont)
        }
        let totalWidth = max(1, ceil(widths.reduce(0, +) + CGFloat(max(0, titles.count - 1)) * spacing))
        let image = NSImage(size: NSSize(width: totalWidth, height: height), flipped: true) { _ in
            var colX: CGFloat = 0
            for (index, title) in titles.enumerated() {
                let colWidth = widths[index]
                let icon = icons.template(for: title.provider)
                let monogramAttr = icon == nil ? NSAttributedString(
                    string: ProviderIcons.monogram(for: title.provider),
                    attributes: [.font: primaryFont, .foregroundColor: NSColor.labelColor]
                ) : nil
                let sessionAttr = title.session.map { attributedLine($0, compact: compact, font: primaryFont) }
                let bottomAttr = title.longest.map {
                    attributedLine($0, compact: compact, font: secondaryFont)
                } ?? NSAttributedString(string: " ", attributes: [.font: secondaryFont, .foregroundColor: NSColor.labelColor])

                let iconW: CGFloat = icon != nil ? 11 : ceil(monogramAttr!.size().width)
                let sessionW: CGFloat = sessionAttr.map { ceil($0.size().width) } ?? 0
                let topW = iconW + (sessionAttr != nil ? 3 + sessionW : 0)
                let topTextH = sessionAttr?.size().height ?? (icon == nil ? monogramAttr!.size().height : 11)
                let topH = max(11, ceil(topTextH))
                let bottomH = ceil(bottomAttr.size().height)
                let stackH = topH + bottomH - 3
                let y0 = floor((height - stackH) / 2)

                let topX = colX + floor((colWidth - topW) / 2)
                if let icon {
                    let iconY = y0 + floor((topH - 11) / 2)
                    let iconRect = NSRect(x: topX, y: iconY, width: 11, height: 11)
                    if let ctx = NSGraphicsContext.current?.cgContext,
                       let cgImage = icon.cgImage(forProposedRect: nil, context: nil, hints: nil) {
                        ctx.saveGState()
                        ctx.translateBy(x: iconRect.minX, y: iconRect.maxY)
                        ctx.scaleBy(x: 1, y: -1)
                        let localRect = CGRect(x: 0, y: 0, width: iconRect.width, height: iconRect.height)
                        ctx.clip(to: localRect, mask: cgImage)
                        ctx.setFillColor(NSColor.labelColor.cgColor)
                        ctx.fill(localRect)
                        ctx.restoreGState()
                    }
                } else if let monogramAttr {
                    let monoY = y0 + floor((topH - monogramAttr.size().height) / 2)
                    monogramAttr.draw(at: NSPoint(x: topX, y: monoY))
                }

                if let sessionAttr {
                    let sessionY = y0 + floor((topH - sessionAttr.size().height) / 2)
                    sessionAttr.draw(at: NSPoint(x: topX + iconW + 3, y: sessionY))
                }

                let bottomW = ceil(bottomAttr.size().width)
                let bottomX = colX + floor((colWidth - bottomW) / 2)
                bottomAttr.draw(at: NSPoint(x: bottomX, y: y0 + topH - 3))
                colX += colWidth + spacing
            }
            return true
        }
        // Keep warning/critical badge colors intact rather than flattening to monochrome template.
        image.isTemplate = false
        return image
    }
}
