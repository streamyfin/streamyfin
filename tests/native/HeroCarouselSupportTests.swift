import Foundation

@main
enum HeroCarouselSupportTests {
  static func expect(_ condition: Bool, _ message: @autoclosure () -> String) {
    precondition(condition, message())
  }

  static func main() {
    testHeroImageTargetQuantization()
    testHeroBackdropCrop()
    testHeroImageCacheKey()
    testHeroSlideWindow()
    testStableHeroRealSlideID()
    testOrientedHeroImageSize()
    testReconcileLegacyHeroSelection()
    print("HeroCarouselSupport tests passed")
  }

  static func testHeroImageTargetQuantization() {
    expect(
      HeroImageTarget.quantized(widthPoints: 447, heightPoints: 250, scale: 3)
        == HeroImageTarget(widthPx: 1344, heightPx: 768),
      "fractional physical sizes round up to 64 px buckets"
    )
    expect(
      HeroImageTarget.quantized(widthPoints: 128, heightPoints: 64, scale: 2)
        == HeroImageTarget(widthPx: 256, heightPx: 128),
      "sizes already on a bucket boundary stay there"
    )
    expect(
      HeroImageTarget.quantized(widthPoints: 0, heightPoints: 100, scale: 2) == nil,
      "a zero width has no target"
    )
    expect(
      HeroImageTarget.quantized(widthPoints: 100, heightPoints: -1, scale: 2) == nil,
      "a negative height has no target"
    )
    expect(
      HeroImageTarget.quantized(widthPoints: 100, heightPoints: 100, scale: 0) == nil,
      "a zero scale has no target"
    )
  }

  static func testHeroBackdropCrop() {
    let landscape = computeHeroBackdropCrop(
      sourceWidth: 1920,
      sourceHeight: 1080,
      targetWidth: 1408,
      targetHeight: 704
    )
    expect(
      landscape?.sourceCrop == HeroCropRect(x: 0, y: 60, width: 1920, height: 960),
      "a wide target center-crops the source height, got \(String(describing: landscape?.sourceCrop))"
    )
    expect(landscape?.thumbnailMaxPixelSize == 1408, "the thumbnail side bounds the decode, got \(String(describing: landscape?.thumbnailMaxPixelSize))")
    expect(
      landscape?.scaledWidth == 1408 && landscape?.scaledHeight == 792,
      "the full source scales uniformly before cropping, got \(String(describing: landscape))"
    )
    expect(
      landscape?.scaledCrop == HeroCropRect(x: 0, y: 44, width: 1408, height: 704),
      "the post-scale crop is centered and inside the thumbnail, got \(String(describing: landscape?.scaledCrop))"
    )

    let small = computeHeroBackdropCrop(
      sourceWidth: 300,
      sourceHeight: 200,
      targetWidth: 600,
      targetHeight: 600
    )
    expect(
      small?.scale == 1 && small?.thumbnailMaxPixelSize == 300,
      "a smaller source is never upscaled, got \(String(describing: small))"
    )
    expect(
      small?.sourceCrop == HeroCropRect(x: 50, y: 0, width: 200, height: 200),
      "a square target center-crops a small landscape source, got \(String(describing: small?.sourceCrop))"
    )

    let portrait = computeHeroBackdropCrop(
      sourceWidth: 1000,
      sourceHeight: 2000,
      targetWidth: 500,
      targetHeight: 500
    )
    expect(
      portrait?.sourceCrop == HeroCropRect(x: 0, y: 500, width: 1000, height: 1000),
      "a square target center-crops a portrait source, got \(String(describing: portrait?.sourceCrop))"
    )
    expect(
      portrait?.scaledCrop == HeroCropRect(x: 0, y: 250, width: 500, height: 500),
      "the scaled portrait crop stays centered, got \(String(describing: portrait?.scaledCrop))"
    )

    let rounded = computeHeroBackdropCrop(
      sourceWidth: 1960,
      sourceHeight: 2249,
      targetWidth: 1152,
      targetHeight: 448
    )
    expect(
      rounded?.scaledCrop == HeroCropRect(x: 0, y: 437, width: 1152, height: 448),
      "integer rounding never leaves the scaled crop smaller than the target, got \(String(describing: rounded?.scaledCrop))"
    )

    expect(
      computeHeroBackdropCrop(sourceWidth: 0, sourceHeight: 100, targetWidth: 100, targetHeight: 100) == nil,
      "a zero source width is invalid"
    )
    expect(
      computeHeroBackdropCrop(sourceWidth: 100, sourceHeight: 100, targetWidth: -1, targetHeight: 100) == nil,
      "a negative target width is invalid"
    )
  }

  static func testHeroImageCacheKey() {
    let url = "https://example.test/image.jpg"
    let first = heroImageCacheKey(
      url: url,
      headers: ["Authorization": "Bearer token", "X-Proxy": "one"],
      target: HeroImageTarget(widthPx: 1344, heightPx: 768)
    )
    let reordered = heroImageCacheKey(
      url: url,
      headers: ["X-Proxy": "one", "Authorization": "Bearer token"],
      target: HeroImageTarget(widthPx: 1344, heightPx: 768)
    )
    expect(first == reordered, "header insertion order does not change the key")
    expect(first.hasPrefix("hero-image-v1|"), "the key carries a versioned format")
    expect(
      heroImageCacheKey(url: url, headers: [:], target: nil) != first,
      "headers and a target are part of the key"
    )
    expect(
      heroImageCacheKey(
        url: url,
        headers: ["Authorization": "Bearer token", "X-Proxy": "two"],
        target: HeroImageTarget(widthPx: 1344, heightPx: 768)
      ) != first,
      "a changed header value changes the key"
    )
    expect(
      heroImageCacheKey(
        url: url,
        headers: ["Authorization": "Bearer token", "X-Proxy": "one"],
        target: HeroImageTarget(widthPx: 1408, heightPx: 768)
      ) != first,
      "a changed target changes the key"
    )
    expect(
      heroImageCacheKey(url: url, headers: ["a": "1|b=2"], target: nil)
        != heroImageCacheKey(url: url, headers: ["a": "1", "b": "2"], target: nil),
      "length-prefixed encoding keeps separator-bearing header values unambiguous"
    )
  }

  static func testHeroSlideWindow() {
    expect(
      isHeroSlideInWindow(realIndex: 9, activeIndex: 0, count: 10, radius: 2),
      "the last item is inside the first item's wrap-around window"
    )
    expect(
      isHeroSlideInWindow(realIndex: 0, activeIndex: 9, count: 10, radius: 1),
      "the first item is inside the last item's wrap-around window"
    )
    expect(
      isHeroSlideInWindow(realIndex: 2, activeIndex: 0, count: 10, radius: 2),
      "an item at the radius boundary is inside"
    )
    expect(
      !isHeroSlideInWindow(realIndex: 3, activeIndex: 0, count: 10, radius: 2),
      "an item past the radius is outside"
    )
    expect(
      isHeroSlideInWindow(realIndex: 0, activeIndex: 0, count: 1, radius: 0),
      "a single item is in its own window"
    )
    expect(
      !isHeroSlideInWindow(realIndex: 0, activeIndex: 0, count: 0, radius: 2),
      "an empty carousel has no window"
    )
    expect(
      !isHeroSlideInWindow(realIndex: -1, activeIndex: 0, count: 10, radius: 2),
      "a negative real index is outside"
    )
    expect(
      !isHeroSlideInWindow(realIndex: 0, activeIndex: 10, count: 10, radius: 2),
      "an out-of-bounds active index is outside"
    )
  }

  static func testStableHeroRealSlideID() {
    expect(
      stableHeroRealSlideID(itemID: "item-1", occurrence: 0) == "real-0-item-1",
      "a unique item's slide id does not depend on its position"
    )
    expect(
      stableHeroRealSlideID(itemID: "item-1", occurrence: 1)
        != stableHeroRealSlideID(itemID: "item-1", occurrence: 2),
      "two duplicate occurrences do not share an id"
    )
    expect(
      stableHeroRealSlideID(itemID: "a", occurrence: 1)
        != stableHeroRealSlideID(itemID: "a-occurrence-1", occurrence: 0),
      "an item id cannot spell another item's occurrence"
    )
  }

  static func testOrientedHeroImageSize() {
    for orientation in 1...4 {
      expect(
        orientedHeroImageSize(width: 1920, height: 1080, exifOrientation: orientation)
          == (1920, 1080),
        "orientation \(orientation) keeps the encoded size"
      )
    }
    for orientation in 5...8 {
      expect(
        orientedHeroImageSize(width: 1920, height: 1080, exifOrientation: orientation)
          == (1080, 1920),
        "orientation \(orientation) turns the image by 90 degrees"
      )
    }
  }

  static func testReconcileLegacyHeroSelection() {
    expect(
      reconcileLegacyHeroSelection(current: 0, oldCount: 1, newCount: 5) == 1,
      "expanding from one item lands on the first real slide, not the leading clone"
    )
    expect(
      reconcileLegacyHeroSelection(current: 0, oldCount: 0, newCount: 5) == 1,
      "expanding from empty lands on the first real slide"
    )
    expect(
      reconcileLegacyHeroSelection(current: 2, oldCount: 5, newCount: 1) == 0,
      "a single item has only slide zero"
    )
    expect(
      reconcileLegacyHeroSelection(current: 2, oldCount: 5, newCount: 0) == 0,
      "an empty carousel resets to zero"
    )
    expect(
      reconcileLegacyHeroSelection(current: 2, oldCount: 5, newCount: 4) == 2,
      "a selection still inside the shrunken slide array is preserved"
    )
    expect(
      reconcileLegacyHeroSelection(current: 7, oldCount: 5, newCount: 4) == 1,
      "a selection past the end of the shrunken slide array resets to the first real slide"
    )
    expect(
      reconcileLegacyHeroSelection(current: -1, oldCount: 5, newCount: 4) == 1,
      "a negative selection resets to the first real slide"
    )
  }
}
