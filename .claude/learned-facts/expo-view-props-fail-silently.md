# Expo View Props Fail Silently

**Date**: 2026-08-18
**Category**: native-modules
**Key files**: `modules/hero-carousel/ios/HeroCarouselModule.swift`

## Detail

`expo-modules-core` applies native view props through `try? prop.set(...)` in `ExpoFabricView.updateProps`, so a failed typed Record or Dictionary conversion is swallowed with no error and the view renders empty. Pass complex view payloads as a single JSON `String` prop instead, as `HeroCarouselModule.swift` does with `payload`: a string has no silent prop conversion failure mode and stays portable across iOS and Android. A string does not make the decode safe: `HeroCarouselExpoView.swift` still decodes `HeroPayload` with `try?` and returns without updating the view on failure. Decode with `do/catch` and report the error.
