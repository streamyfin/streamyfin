# Who is on screen, on Android

The Android twin of [the Apple version](../../../../../../../../../ios/OnScreen/README.md): while the controls are up,
the native player names the cast members in the picture, all on the device. The matching and the timing are the same;
the cases both must agree on are in `tests/native/Fixtures/on-screen-match.json`.

- `PictureCopier` copies the video surface, whichever engine draws to it. The controls are not in the copy.
- `FaceFinder` finds the faces with YuNet and turns each into an embedding with SFace. `FaceGeometry` is the
  arithmetic around them.
- `OnScreenMatch` compares them with the portraits of the title's own cast, and with nobody else's.
- `OnScreenPeopleModel` decides when to look, and keeps the last four seconds under hidden controls.
- `OnScreenPeopleViews` shows a list of people, whoever made it.

It needs no particular chip. Three of the first portraits are timed, and a device that takes more than
`MAX_PORTRAIT_MS` for one turns it off, menu item and all, until the app starts again. A device sold as short of memory never starts it:
the models hold some 80 MB while the player is open. It works in the emulator.

## The models

In `src/main/assets/onscreen`, run by [LiteRT](https://ai.google.dev/edge/litert) on the processor:

- `yunet.tflite` is `face_detection_yunet_2023mar.onnx` from
  [OpenCV Zoo](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) (MIT, `LICENSE-YuNet.txt`),
  with its input fixed at 960 x 544. A larger one names no more faces, 640 x 384 names 7 % fewer.
- `sface.tflite` is `face_recognition_sface_2021dec.onnx`, the model of the Apple version (Apache 2.0,
  `LICENSE-SFace.txt`), a quarter of its size in 8 bits.

Both were converted with `onnx2tf`. Its own 8 bit version of SFace returns noise, so `ai-edge-quantizer` made it from
the 32 bit one, for `CONV_2D` and `FULLY_CONNECTED` only: the depthwise layers in 8 bits are not run by XNNPACK, and
they weigh next to nothing.

On 1,000 frames of ten films and episodes they name 571 faces, about 1.6 % of them wrong, where the Apple version
names 576 and 1.0 %.
