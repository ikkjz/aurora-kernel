import AppKit
import CoreText

/// CSS 字体描述 → CTFont。与 WebKit macOS 默认族保持一致；网页字体按文档登记，只在本标签生效。
/// 只在所属渲染器的串行队列中使用。
final class NativeFontRegistry {
    struct Face {
        let weightRange: ClosedRange<Int>
        let italic: Bool
        let descriptor: CTFontDescriptor
    }

    private(set) var document = -1
    private var faces: [String: [Face]] = [:]
    private var cache: [NativeFontSpec: CTFont] = [:]
    private(set) var webFontFailures = 0
    private(set) var webFontsRegistered = 0
    /// 可用字体集合每次变化时递增（文档切换、网页字体注册）
    private(set) var generation = 0

    private static let availableFamilies: [String: String] = {
        let names = (CTFontManagerCopyAvailableFontFamilyNames() as? [String]) ?? []
        var map: [String: String] = [:]
        for name in names { map[name.lowercased()] = name }
        return map
    }()

    /// 新文档到达时丢弃旧文档的网页字体；同一文档的字体可以先于首帧到达
    func prepare(document: Int) {
        guard document > self.document else { return }
        self.document = document
        faces.removeAll()
        cache.removeAll()
        generation += 1
    }

    @discardableResult
    func register(family: String, weight: ClosedRange<Int>, italic: Bool, data: Data, document: Int) -> Bool {
        prepare(document: document)
        guard document == self.document else { return false }
        let key = Self.normalize(family)
        guard !key.isEmpty, let descriptor = CTFontManagerCreateFontDescriptorFromData(data as CFData) else {
            webFontFailures += 1
            return false
        }
        faces[key, default: []].append(Face(weightRange: weight, italic: italic, descriptor: descriptor))
        cache.removeAll()
        generation += 1
        webFontsRegistered += 1
        return true
    }

    static func normalize(_ family: String) -> String {
        var name = family.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.count >= 2, let first = name.first, let last = name.last, (first == "\"" || first == "'"), first == last {
            name = String(name.dropFirst().dropLast())
        }
        return name.lowercased()
    }

    func font(_ spec: NativeFontSpec) -> CTFont {
        if let cached = cache[spec] { return cached }
        var resolved: CTFont?
        for family in spec.families {
            if let font = resolve(family: Self.normalize(family), spec: spec) { resolved = font; break }
        }
        let font = resolved ?? named("Times", spec: spec) ?? CTFontCreateWithName("Times" as CFString, spec.size, nil)
        if cache.count > 512 { cache.removeAll() }
        cache[spec] = font
        return font
    }

    private func resolve(family: String, spec: NativeFontSpec) -> CTFont? {
        if let list = faces[family], let face = bestFace(list, weight: spec.weight, italic: spec.italic) {
            return CTFontCreateWithFontDescriptor(face.descriptor, spec.size, nil)
        }
        switch family {
        case "serif": return named("Times", spec: spec)
        case "sans-serif": return named("Helvetica", spec: spec)
        case "monospace": return named("Courier", spec: spec)
        case "cursive": return named("Apple Chancery", spec: spec)
        case "fantasy": return named("Papyrus", spec: spec)
        case "system-ui", "-apple-system", "blinkmacsystemfont", "ui-sans-serif":
            return system(spec, design: nil)
        case "ui-serif": return system(spec, design: .serif)
        case "ui-rounded": return system(spec, design: .rounded)
        case "ui-monospace":
            return italicized(NSFont.monospacedSystemFont(ofSize: spec.size, weight: Self.appKitWeight(spec.weight)) as CTFont, spec.italic)
        default:
            guard let actual = Self.availableFamilies[family] else { return nil }
            return named(actual, spec: spec)
        }
    }

    private func bestFace(_ list: [Face], weight: Int, italic: Bool) -> Face? {
        let styled = list.filter { $0.italic == italic }
        let pool = styled.isEmpty ? list : styled
        // CSS 字重匹配：命中区间优先；否则 ≤400 先找更细、>500 先找更粗，最后找最近
        return pool.min { a, b in Self.weightDistance(a.weightRange, weight) < Self.weightDistance(b.weightRange, weight) }
    }

    private static func weightDistance(_ range: ClosedRange<Int>, _ weight: Int) -> Int {
        if range.contains(weight) { return 0 }
        let nearest = weight < range.lowerBound ? range.lowerBound : range.upperBound
        let lighterPreferred = weight <= 450
        let penalty = (nearest < weight) == lighterPreferred ? 0 : 1000
        return abs(nearest - weight) + penalty
    }

    private func named(_ family: String, spec: NativeFontSpec) -> CTFont? {
        var traits: [CFString: Any] = [kCTFontWeightTrait: Self.weightTrait(spec.weight)]
        if spec.italic { traits[kCTFontSymbolicTrait] = CTFontSymbolicTraits.traitItalic.rawValue }
        let attributes: [CFString: Any] = [kCTFontFamilyNameAttribute: family, kCTFontTraitsAttribute: traits]
        let request = CTFontDescriptorCreateWithAttributes(attributes as CFDictionary)
        let mandatory: Set<CFString> = [kCTFontFamilyNameAttribute]
        guard let match = CTFontDescriptorCreateMatchingFontDescriptor(request, mandatory as CFSet) else { return nil }
        return CTFontCreateWithFontDescriptor(match, spec.size, nil)
    }

    private func system(_ spec: NativeFontSpec, design: NSFontDescriptor.SystemDesign?) -> CTFont {
        var font = NSFont.systemFont(ofSize: spec.size, weight: Self.appKitWeight(spec.weight))
        if let design = design, let descriptor = font.fontDescriptor.withDesign(design),
           let designed = NSFont(descriptor: descriptor, size: spec.size) { font = designed }
        return italicized(font as CTFont, spec.italic)
    }

    private func italicized(_ font: CTFont, _ italic: Bool) -> CTFont {
        guard italic else { return font }
        return CTFontCreateCopyWithSymbolicTraits(font, 0, nil, .traitItalic, .traitItalic) ?? font
    }

    static func weightTrait(_ weight: Int) -> CGFloat {
        let table: [(Int, CGFloat)] = [(100, -0.8), (200, -0.6), (300, -0.4), (400, 0), (500, 0.23),
                                       (600, 0.3), (700, 0.4), (800, 0.56), (900, 0.62)]
        let clamped = min(900, max(100, weight))
        for i in 0..<(table.count - 1) where clamped <= table[i + 1].0 {
            let (w0, t0) = table[i], (w1, t1) = table[i + 1]
            return t0 + (t1 - t0) * CGFloat(clamped - w0) / CGFloat(w1 - w0)
        }
        return 0.62
    }

    static func appKitWeight(_ weight: Int) -> NSFont.Weight {
        NSFont.Weight(rawValue: weightTrait(weight))
    }

    /// CSS font-weight 描述符："400"、"bold"、"100 900"
    static func weightRange(_ text: String) -> ClosedRange<Int> {
        let parts = text.lowercased().split(whereSeparator: { $0 == " " || $0 == "\t" }).compactMap { part -> Int? in
            switch part {
            case "normal": return 400
            case "bold": return 700
            default: return Int(part).map { min(1000, max(1, $0)) }
            }
        }
        guard let first = parts.first else { return 400...400 }
        let last = parts.count > 1 ? parts[1] : first
        return min(first, last)...max(first, last)
    }
}
