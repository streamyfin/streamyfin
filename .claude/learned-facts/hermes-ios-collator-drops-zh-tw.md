# Hermes on iOS Drops zh-TW to zh

**Date**: 2026-12-14
**Category**: state-and-data
**Key files**: `utils/collation.ts` (`COLLATION_LOCALES`), `utils/collation.test.ts`

## Detail

Hermes builds `Intl.Collator` on iOS from `-[NSString compare:options:range:locale:]`
(`lib/Platform/Intl/PlatformIntlApple.mm` in the Hermes the app ships). Before
it gets there it looks the requested tag up in `[NSLocale availableLocaleIdentifiers]`
with the spec's plain lookup: an exact entry, or the tag cut one subtag at a
time. It never adds a script.

iOS lists Traditional Chinese only as `zh_Hant_TW` (and `zh_Hant`), never
`zh_TW`. So `new Intl.Collator("zh-TW")` resolves to `zh`, whose order is
pinyin, Simplified Chinese's, instead of strokes. Apple's own API is fine:
`Locale(identifier: "zh_TW")` sorts by strokes. Only Hermes's lookup step
loses it. `zh-CN` lands on `zh` the same way, which is pinyin and so right.

Android resolves `zh-TW` itself: Hermes's Java side matches with ICU's
`ULocale.acceptLanguage`, which knows the scriptless aliases (ICU 58 to 66)
or adds likely subtags (ICU 67 on).

Hermes has no `Intl.Locale`, so `maximize()` is not there to add the script.
Ask for the full tag, `zh-Hant-TW`, which both platforms list.

Checked on the iOS 27.3 simulator with the system's own locale list and
collation, and Hermes's lookup reproduced from its source; every other
language of `APP_LANGUAGES` resolves to itself (Klingon to the device's).

## Symptom pattern

A list sorted in Traditional Chinese comes out in pinyin order on iPhone and
in stroke order on Android and in Jest (Node finds `zh-TW` itself).
