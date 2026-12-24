import AVFoundation
import ImageIO
import MudrixCore
import SwiftUI
import UIKit

enum MediaMetadata {
    static func imageSize(at url: URL) -> CGSize? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = props[kCGImagePropertyPixelWidth] as? CGFloat,
              let height = props[kCGImagePropertyPixelHeight] as? CGFloat else { return nil }
        let orientation = props[kCGImagePropertyOrientation] as? UInt32 ?? 1
        return (5...8).contains(orientation) ? CGSize(width: height, height: width) : CGSize(width: width, height: height)
    }

    static func video(at url: URL) async -> (duration: TimeInterval?, size: CGSize?) {
        let asset = AVURLAsset(url: url)
        let duration = try? await asset.load(.duration).seconds
        var size: CGSize?
        if let track = try? await asset.loadTracks(withMediaType: .video).first,
           let natural = try? await track.load(.naturalSize),
           let transform = try? await track.load(.preferredTransform) {
            let rect = CGRect(origin: .zero, size: natural).applying(transform)
            size = CGSize(width: abs(rect.width), height: abs(rect.height))
        }
        return (duration, size)
    }

    static func videoFrame(at url: URL, maxSize: CGFloat = 800) async -> (data: Data, width: Int, height: Int)? {
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: maxSize, height: maxSize)
        guard let frame = try? await generator.image(at: .zero).image,
              let data = UIImage(cgImage: frame).jpegData(compressionQuality: 0.8) else { return nil }
        return (data, frame.width, frame.height)
    }

    static func duration(at url: URL) async -> TimeInterval? {
        try? await AVURLAsset(url: url).load(.duration).seconds
    }

    static func temporaryCopy(of data: Data, filename: String) throws -> URL {
        let url = try temporaryURL(filename)
        try data.write(to: url)
        return url
    }

    /// Copies on disk: a long video read into memory would end the app
    static func temporaryCopy(ofFile file: URL, filename: String) throws -> URL {
        let url = try temporaryURL(filename)
        try FileManager.default.copyItem(at: file, to: url)
        return url
    }

    /// A copy of a file picked in the Files app, which may still have to come from iCloud
    static func importFile(_ file: URL) async throws -> URL {
        let scoped = file.startAccessingSecurityScopedResource()
        defer { if scoped { file.stopAccessingSecurityScopedResource() } }
        var coordination: NSError?
        var copy: Result<URL, Error>?
        NSFileCoordinator().coordinate(readingItemAt: file, options: .withoutChanges, error: &coordination) { readable in
            copy = Result { try temporaryCopy(ofFile: readable, filename: file.lastPathComponent) }
        }
        if let coordination { throw coordination }
        guard let copy else { throw CocoaError(.fileReadUnknown) }
        return try copy.get()
    }

    /// The picture shown before sending and while uploading; nil for anything but photos and videos
    static func preview(at url: URL, isVideo: Bool) async -> UIImage? {
        if isVideo { return await videoFrame(at: url).flatMap { UIImage(data: $0.data) } }
        return AnimatedImage.thumbnail(at: url, maxPixelSize: 1200)
    }

    private static func temporaryURL(_ filename: String) throws -> URL {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent(filename)
    }

    /// The BlurHash other clients show while a picture or video loads, from a 32 px copy of the picture
    static func blurhash(of data: Data) async -> String? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return await blurhash(source)
    }

    static func blurhash(at url: URL) async -> String? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        return await blurhash(source)
    }

    private static func blurhash(_ source: CGImageSource) async -> String? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 32,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        let width = image.width, height = image.height
        var pixels = Data(count: width * height * 4)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: width, height: height, bitsPerComponent: 8,
                                          bytesPerRow: width * 4, space: space,
                                          bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn else { return nil }
        return try? await MudrixClient.encodeBlurhash(rgba: pixels, width: width, height: height)
    }
}

/// Decodes BlurHashes into small pictures, kept in memory
enum Blurhash {
    private static let size = 32
    private static let cache = NSCache<NSString, UIImage>()

    static func image(_ hash: String) async -> UIImage? {
        if let cached = cache.object(forKey: hash as NSString) { return cached }
        guard let pixels = try? await MudrixClient.decodeBlurhash(hash: hash, width: size, height: size),
              pixels.count == size * size * 4,
              let provider = CGDataProvider(data: pixels as CFData),
              let space = CGColorSpace(name: CGColorSpace.sRGB),
              let cgImage = CGImage(width: size, height: size, bitsPerComponent: 8, bitsPerPixel: 32,
                                    bytesPerRow: size * 4, space: space,
                                    bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
                                    provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
        else { return nil }
        let image = UIImage(cgImage: cgImage)
        cache.setObject(image, forKey: hash as NSString)
        return image
    }
}

/// The sender's BlurHash, or the plain fill when there is none, while a picture or video loads
struct BlurhashPlaceholder: View {
    let hash: String?
    @Environment(\.theme) private var theme
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            theme.fill
            if let image {
                Image(uiImage: image).resizable()
            }
        }
        .task(id: hash) {
            image = nil
            guard let hash else { return }
            image = await Blurhash.image(hash)
        }
    }
}

enum AnimatedImage {
    static let maxPixelSize: CGFloat = 2560

    static func image(from data: Data, animated: Bool) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return UIImage(data: data) }
        let count = CGImageSourceGetCount(source)
        guard animated, count > 1 else { return still(data, source: source) }
        let downscale = longestSide(source).map { $0 > maxPixelSize } ?? false
        var frames: [UIImage] = []
        var duration: TimeInterval = 0
        for index in 0..<count {
            let decoded = downscale
                ? CGImageSourceCreateThumbnailAtIndex(source, index, thumbnailOptions)
                : CGImageSourceCreateImageAtIndex(source, index, nil)
            guard let cgImage = decoded else { continue }
            frames.append(UIImage(cgImage: cgImage))
            let props = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any]
            let frame = (props?[kCGImagePropertyGIFDictionary] ?? props?[kCGImagePropertyWebPDictionary]
                ?? props?[kCGImagePropertyPNGDictionary]) as? [CFString: Any]
            let delay = (frame?[kCGImagePropertyGIFUnclampedDelayTime] as? Double)
                ?? (frame?[kCGImagePropertyGIFDelayTime] as? Double)
                ?? (frame?[kCGImagePropertyWebPUnclampedDelayTime] as? Double)
                ?? (frame?[kCGImagePropertyWebPDelayTime] as? Double)
                ?? (frame?[kCGImagePropertyAPNGUnclampedDelayTime] as? Double)
                ?? (frame?[kCGImagePropertyAPNGDelayTime] as? Double) ?? 0.1
            duration += max(delay, 0.02)
        }
        return UIImage.animatedImage(with: frames, duration: duration)
    }

    /// The first frame, scaled down to fit `maxPixelSize`
    static func thumbnail(from data: Data, maxPixelSize: CGFloat) -> UIImage? {
        CGImageSourceCreateWithData(data as CFData, nil).flatMap { thumbnail($0, maxPixelSize) }
    }

    static func thumbnail(at url: URL, maxPixelSize: CGFloat) -> UIImage? {
        CGImageSourceCreateWithURL(url as CFURL, nil).flatMap { thumbnail($0, maxPixelSize) }
    }

    private static func thumbnail(_ source: CGImageSource, _ maxPixelSize: CGFloat) -> UIImage? {
        CGImageSourceCreateThumbnailAtIndex(source, 0, fitting(maxPixelSize)).map { UIImage(cgImage: $0) }
    }

    private static let thumbnailOptions = fitting(maxPixelSize)

    private static func fitting(_ maxPixelSize: CGFloat) -> CFDictionary {
        [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
        ] as CFDictionary
    }

    private static func longestSide(_ source: CGImageSource) -> CGFloat? {
        guard let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = props[kCGImagePropertyPixelWidth] as? CGFloat,
              let height = props[kCGImagePropertyPixelHeight] as? CGFloat else { return nil }
        return max(width, height)
    }

    private static func still(_ data: Data, source: CGImageSource) -> UIImage? {
        guard let longest = longestSide(source), longest > maxPixelSize,
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbnailOptions) else { return UIImage(data: data) }
        return UIImage(cgImage: image)
    }
}


/// Shows a UIImage and plays it when it's animated. SwiftUI's Image only draws the first
/// frame of an animated UIImage, so GIFs and animated stickers need a UIImageView. The frames
/// run as a layer animation: unlike UIImageView's own, replacing it always restarts it.
struct AnimatedImageView: UIViewRepresentable {
    let image: UIImage
    var contentMode: UIView.ContentMode = .scaleAspectFill
    var loops = 0

    final class Coordinator {
        var shown: (image: UIImage, loops: Int)?
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class FramesView: UIImageView {
        var frames: CAKeyframeAnimation?

        override init(frame: CGRect) {
            super.init(frame: frame)
            NotificationCenter.default.addObserver(self, selector: #selector(resume),
                                                   name: UIApplication.willEnterForegroundNotification, object: nil)
        }

        required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            resume()
        }

        // Core Animation drops the animation when the view leaves the window or the app backgrounds
        @objc func resume() {
            guard window != nil, let frames, layer.animation(forKey: AnimatedImageView.animationKey) == nil else { return }
            layer.add(frames, forKey: AnimatedImageView.animationKey)
        }
    }

    func makeUIView(context: Context) -> FramesView {
        let view = FramesView(frame: .zero)
        view.clipsToBounds = true
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentCompressionResistancePriority(.defaultLow, for: .vertical)
        view.setContentHuggingPriority(.defaultLow, for: .horizontal)
        view.setContentHuggingPriority(.defaultLow, for: .vertical)
        return view
    }

    func updateUIView(_ view: FramesView, context: Context) {
        view.contentMode = contentMode
        if let shown = context.coordinator.shown, shown.image === image, shown.loops == loops {
            view.resume()
            return
        }
        context.coordinator.shown = (image, loops)
        guard let frames = image.images else {
            view.frames = nil
            view.layer.removeAnimation(forKey: Self.animationKey)
            view.image = image
            return
        }
        view.image = frames.first
        let animation = CAKeyframeAnimation(keyPath: "contents")
        animation.values = frames.compactMap(\.cgImage)
        animation.calculationMode = .discrete
        animation.duration = image.duration
        animation.repeatCount = loops == 0 ? .infinity : Float(loops)
        // Only endless loops come back; one played a set number of times stays finished
        view.frames = loops == 0 ? animation : nil
        view.layer.add(animation, forKey: Self.animationKey)
    }

    fileprivate static let animationKey = "frames"
}

private struct AnimatesMediaKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    var animatesMedia: Bool {
        get { self[AnimatesMediaKey.self] }
        set { self[AnimatesMediaKey.self] = newValue }
    }
}
