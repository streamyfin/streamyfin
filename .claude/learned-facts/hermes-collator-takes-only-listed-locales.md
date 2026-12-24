# Hermes's Collator Takes Only a Locale the Platform Lists

**Date**: 2026-12-14
**Category**: state-and-data
**Key files**: `utils/collation.ts` (`collationLocales`), `utils/collation.test.ts`

## Detail

Hermes takes an `Intl.Collator`'s language from the platform's own list of
locales, never the tag as asked, and each platform falls back its own way:

- iOS (`lib/Platform/Intl/PlatformIntlApple.mm`) looks the tag up in
  `[NSLocale availableLocaleIdentifiers]` with the spec's plain lookup: an
  exact entry, or the tag cut one subtag at a time.
- Android (`LocaleMatcher.bestFitBestAvailableLocale` in Hermes's Java side)
  asks ICU's `ULocale.acceptLanguage` and keeps the answer only when it is not
  a fallback, which ICU reports for any locale other than the one asked for.
  Otherwise the collator takes the device's default locale.

Both lists name some languages only with their script: Chinese as `zh_Hans_CN`
and `zh_Hant_TW`, never `zh_CN` or `zh_TW` (ICU's aliases, which
`ULocale.getAvailableLocales()` leaves out). So `zh-TW` became `zh` on iOS,
pinyin instead of strokes, and `zh-CN` took an English phone's order on
Android: code point order, which for genre names is the server's.

Hermes has no `Intl.Locale`, so `maximize()` is not there to add the script.
`collationLocales` asks for a list, the tag with its script first, then the
tag. Each platform takes the first it lists, and a language neither lists
(Klingon) still gets the device's order. Chinese is the only app language that
needs it: a new one written in several scripts (Serbian, Punjabi) and added
with a region goes in `TAGS_WITH_SCRIPT` too.

`new Intl.Collator` throws a RangeError on a malformed tag (`pt_BR`), and the
plugin can send any string as the app's language: `textCollator` then takes
the device's order.

## Symptom pattern

A list sorted in one language is right in Jest (Node resolves every form
itself) and on a device set to that language, and wrong elsewhere: Traditional
Chinese in pinyin order on Apple devices, Simplified Chinese unsorted on an
Android device in another language.
