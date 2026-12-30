# Who is on screen

While the controls are up, the native player names the cast members in the picture. It all
happens on the device: nothing read from a face is saved or sent. Its Android twin is in
`android/src/main/java/expo/modules/mpvplayer/nativeplayer/onscreen`.

- `FrameKeepingDisplayLayer` holds the last frame mpv drew, `FramePainter` turns it into a picture.
- `FaceFinder` finds the faces with Vision and turns each into an embedding with SFace.
- `OnScreenMatch` compares them with the portraits of the title's own cast, and with nobody else's.
- `OnScreenPeopleModel` decides when to look. Under hidden controls it copies a picture a second and keeps
  the last four in memory, for whoever left just before a pause.
- `OnScreenPeopleViews` shows the names.

It needs an A12 chip or newer and stays off in the simulator, where Core ML gives wrong
embeddings. Test it on a device. Only actors with a portrait on the server can be named, and
Jellyfin's TMDb plugin saves 15 actors per title unless its Max Cast Members setting is raised.

## The model

`Models/SFace.mlpackage` is `face_recognition_sface_2021dec.onnx` from
[OpenCV Zoo](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface)
(Apache 2.0, `Models/LICENSE-SFace.txt`), converted to Core ML and with its weights quantized to
8 bits: `coremltools`, `ImageType` input `face` (RGB, 112 x 112), output `embedding`,
`linear_quantize_weights` with `linear_symmetric`.
