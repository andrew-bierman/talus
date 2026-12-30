# Sample region

The iPhone and Mac apps ship whatever trip pack is in this folder and offer it as **Try the Sample Region**
on first launch. Datasets stay out of Git, so only this file is committed. Without a pack the button is hidden.

Fill it with the Leadville pack before an archive (see `../scripts/sample-region.sh --help`):

```sh
apps/ios/scripts/sample-region.sh
```

Map and place data © OpenStreetMap contributors and Protomaps, under ODbL 1.0. The attribution travels in the
pack's `manifest.json`, which the app shows on the map.
