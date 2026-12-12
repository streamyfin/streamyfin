import Foundation

struct HeroImageTarget: Equatable, Hashable, Sendable {
  let widthPx: Int
  let heightPx: Int

  init(widthPx: Int, heightPx: Int) {
    self.widthPx = widthPx
    self.heightPx = heightPx
  }

  static func quantized(
    widthPoints: Double,
    heightPoints: Double,
    scale: Double
  ) -> HeroImageTarget? {
    guard widthPoints > 0, heightPoints > 0, scale > 0,
      widthPoints.isFinite, heightPoints.isFinite, scale.isFinite
    else { return nil }
    return HeroImageTarget(
      widthPx: quantizedPixels(widthPoints, scale: scale),
      heightPx: quantizedPixels(heightPoints, scale: scale)
    )
  }

  private static func quantizedPixels(_ points: Double, scale: Double) -> Int {
    Int((points * scale / 64).rounded(.up)) * 64
  }
}

struct HeroCropRect: Equatable {
  let x: Int
  let y: Int
  let width: Int
  let height: Int
}

struct HeroBackdropCrop: Equatable {
  let sourceCrop: HeroCropRect
  let scale: Double
  let scaledWidth: Int
  let scaledHeight: Int
  let scaledCrop: HeroCropRect
  let thumbnailMaxPixelSize: Int
}

/// EXIF orientations 5–8 turn the image by 90°, so it displays with its encoded
/// width and height swapped.
func orientedHeroImageSize(
  width: Int,
  height: Int,
  exifOrientation: Int
) -> (width: Int, height: Int) {
  (5...8).contains(exifOrientation) ? (height, width) : (width, height)
}

func computeHeroBackdropCrop(
  sourceWidth: Int,
  sourceHeight: Int,
  targetWidth: Int,
  targetHeight: Int
) -> HeroBackdropCrop? {
  guard sourceWidth > 0, sourceHeight > 0, targetWidth > 0, targetHeight > 0
  else { return nil }

  let sourceCrop = centerHeroCropRect(
    sourceWidth: sourceWidth,
    sourceHeight: sourceHeight,
    targetWidth: targetWidth,
    targetHeight: targetHeight
  )
  let scale = min(
    1,
    max(
      Double(targetWidth) / Double(sourceCrop.width),
      Double(targetHeight) / Double(sourceCrop.height)
    )
  )
  let scaledWidth = max(1, Int((Double(sourceWidth) * scale).rounded(.up)))
  let scaledHeight = max(1, Int((Double(sourceHeight) * scale).rounded(.up)))
  let scaledCrop = centerHeroCropRect(
    sourceWidth: scaledWidth,
    sourceHeight: scaledHeight,
    targetWidth: targetWidth,
    targetHeight: targetHeight
  )
  let thumbnailMaxPixelSize = max(
    1,
    Int((Double(max(sourceWidth, sourceHeight)) * scale).rounded(.up))
  )
  return HeroBackdropCrop(
    sourceCrop: sourceCrop,
    scale: scale,
    scaledWidth: scaledWidth,
    scaledHeight: scaledHeight,
    scaledCrop: scaledCrop,
    thumbnailMaxPixelSize: thumbnailMaxPixelSize
  )
}

private func centerHeroCropRect(
  sourceWidth: Int,
  sourceHeight: Int,
  targetWidth: Int,
  targetHeight: Int
) -> HeroCropRect {
  let sourceAspect = Double(sourceWidth) / Double(sourceHeight)
  let targetAspect = Double(targetWidth) / Double(targetHeight)
  let cropWidth: Int
  let cropHeight: Int
  if sourceAspect > targetAspect {
    cropHeight = sourceHeight
    cropWidth = max(
      1,
      min(sourceWidth, Int((Double(sourceHeight) * targetAspect).rounded(.up)))
    )
  } else {
    cropWidth = sourceWidth
    cropHeight = max(
      1,
      min(sourceHeight, Int((Double(sourceWidth) / targetAspect).rounded(.up)))
    )
  }
  return HeroCropRect(
    x: (sourceWidth - cropWidth) / 2,
    y: (sourceHeight - cropHeight) / 2,
    width: cropWidth,
    height: cropHeight
  )
}

func heroImageCacheKey(
  url: String,
  headers: [String: String],
  target: HeroImageTarget?
) -> String {
  var key = "hero-image-v1|u\(url.utf8.count):\(url)|h"
  for name in headers.keys.sorted() {
    guard let value = headers[name] else { continue }
    key += "\(name.utf8.count):\(name)=\(value.utf8.count):\(value);"
  }
  if let target {
    key += "|t\(target.widthPx)x\(target.heightPx)"
  } else {
    key += "|t-"
  }
  return key
}

func isHeroSlideInWindow(
  realIndex: Int,
  activeIndex: Int,
  count: Int,
  radius: Int
) -> Bool {
  guard count > 0,
    realIndex >= 0, realIndex < count,
    activeIndex >= 0, activeIndex < count
  else { return false }
  let distance = abs(realIndex - activeIndex)
  return min(distance, count - distance) <= radius
}

func stableHeroRealSlideID(itemID: String, occurrence: Int) -> String {
  // The occurrence goes first: no item id can then spell another slide's id.
  "real-\(occurrence)-\(itemID)"
}

func reconcileLegacyHeroSelection(
  current: Int,
  oldCount: Int,
  newCount: Int
) -> Int {
  guard newCount > 1 else { return 0 }
  if oldCount <= 1 {
    return 1
  }
  let slideCount = newCount + 2
  guard current >= 0, current < slideCount else { return 1 }
  return current
}
